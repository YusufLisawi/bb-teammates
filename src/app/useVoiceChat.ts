// Voice for a live call with one chat. It runs for as long as the call does
// (the bridge mounts it, see call.ts). What you say is transcribed in pieces at
// each pause and sent once you've finished: how long that takes depends on how
// your words end and on the pauses you usually take (turns.ts), and "Send now"
// skips the wait. Teammates' new replies in that chat are read out in their
// voice, never over you or while what you said is still waiting to go.
import { useCallback, useEffect, useRef, useState } from "react";
import { experimental_usePluginId } from "@get-bb/plugin-sdk/app";
import type { Member, RoomMessage } from "../contract.js";
import type { useTeamRpc } from "./data.js";
import { VoiceEngine, type Utterance, type VoiceState } from "./voice.js";
import { PATIENCE, Rhythm, TurnTaker, type Patience } from "./turns.js";
import { splitDetails } from "../brief.js";
import { speakable } from "../speakable.js";
import { call } from "./call.js";

const MUTE_KEY = "teammates:voice:muted:v1";
const PATIENCE_KEY = "teammates:voice:patience:v1";
const RHYTHM_KEY = "teammates:voice:rhythm:v1";

/** Drops sound-event tags; a fragment that is only noise or a filler word comes back empty. */
export function cleanTranscript(text: string): string {
  const clean = text
    .replace(/[([][^)\]]*[)\]]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(clean)) return "";
  if (/^(uh+|um+|hmm+|mm+|ah+|eh+|er+|oh)[.!?,]*$/iu.test(clean)) return "";
  return clean;
}

function rememberedMute(): boolean {
  try {
    return window.localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberedPatience(): Patience {
  try {
    const saved = window.localStorage.getItem(PATIENCE_KEY);
    return (PATIENCE as readonly string[]).includes(saved ?? "")
      ? (saved as Patience)
      : "normal";
  } catch {
    return "normal";
  }
}

function rememberedRhythm(): number[] {
  try {
    const saved = JSON.parse(window.localStorage.getItem(RHYTHM_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((n) => typeof n === "number") : [];
  } catch {
    return [];
  }
}

function remember(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Only the remembered choice is lost.
  }
}

/** "Kai, can you…" said in the room becomes "@Kai can you…". */
export function addressSpoken(
  text: string,
  members: readonly Member[],
): string {
  const match =
    /^\s*(?:hey\s+|ok\s+|okay\s+)?([\p{L}-]+)[,:]?\s+([\s\S]+)$/iu.exec(text);
  if (!match) return text;
  const member = members.find(
    (candidate) => candidate.name.toLowerCase() === match[1]!.toLowerCase(),
  );
  return member ? `@${member.name} ${match[2]}` : text;
}

export function useVoiceChat({
  channel,
  agent,
  members,
  messages,
  rpc,
  send,
}: {
  channel: string;
  agent: Member | undefined;
  members: readonly Member[];
  messages: readonly RoomMessage[];
  rpc: ReturnType<typeof useTeamRpc>;
  /** Posts what you said, marked as said in the call. */
  send: (text: string) => Promise<void>;
}) {
  const pluginId = experimental_usePluginId();
  /** Mounted only while a call runs; ending it unmounts this hook. */
  const on = true;
  const [speakerMuted, setSpeakerMuted] = useState(rememberedMute);
  const [micPaused, setMicPaused] = useState(false);
  /** Mic loudness for the live-mode animation, smoothed. */
  const [level, setLevel] = useState(0);
  const [state, setState] = useState<VoiceState>("off");
  const [detail, setDetail] = useState<string | null>(null);
  /** Takes being transcribed right now. */
  const [transcribing, setTranscribing] = useState(0);
  const [ready, setReady] = useState<{
    ok: boolean;
    message: string | null;
  } | null>(null);
  /** How long to wait for you to carry on. */
  const [patience, setPatienceState] = useState<Patience>(rememberedPatience);
  const patienceRef = useRef(patience);
  patienceRef.current = patience;
  /** Who speaks replies: "browser" for the built-in voices, else a provider. */
  const speakWith = useRef<string>("browser");
  const engine = useRef<VoiceEngine | null>(null);
  const latest = useRef({ channel, agent, members, send });
  latest.current = { channel, agent, members, send };
  /** Messages up to this id are never read aloud. */
  const spokenUpTo = useRef(Number.MAX_SAFE_INTEGER);
  /** Collects what you say into a turn and sends it once you've finished. */
  const turn = useRef<TurnTaker | null>(null);
  /** What you said that's waiting to be sent, as text so far. */
  const [held, setHeld] = useState("");
  /** The wait before sending, while it runs: its whole length and what's left, in ms. */
  const [settle, setSettle] = useState<{ total: number; left: number } | null>(
    null,
  );

  const latestMembers = useRef(members);
  latestMembers.current = members;
  /** A reply to read out: provider audio from /tts, or the browser's own voice. */
  const ttsUrl = useCallback(
    (agentId: string, text: string): Utterance => {
      if (speakWith.current === "browser") {
        const team = latestMembers.current;
        const index = team.findIndex((member) => member.id === agentId);
        return {
          text: speakable(text),
          voice: team[index]?.voice ?? null,
          seed: Math.max(0, index),
        };
      }
      return {
        url: `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/tts?${new URLSearchParams({ agent: agentId, text }).toString()}`,
      };
    },
    [pluginId],
  );

  useEffect(() => {
    rpc.call("voice_status", null).then(
      (status) => {
        speakWith.current = status.speak;
        setReady({ ok: status.ready, message: status.message });
      },
      () => setReady({ ok: false, message: "Voice isn't available." }),
    );
  }, [rpc]);

  // Start or stop the engine with the call.
  useEffect(() => {
    if (!on || !ready?.ok) return;
    const voice = new VoiceEngine({
      onLevel: (next) => setLevel((current) => current * 0.5 + next * 0.5),
      onState: (next, why) => {
        setState(next);
        setDetail(why ?? null);
      },
      onSpeechStart: () => taker.speechStart(),
      onTake: (audio, { endedAt, continuing }) => {
        const piece = taker.speechEnd(audio ? endedAt : null, continuing);
        if (!audio || !piece) return;
        setTranscribing((count) => count + 1);
        rpc
          .call("voice_transcribe", { audio })
          .then(
            ({ text }) => taker.heard(piece, cleanTranscript(text)),
            () => taker.heard(piece, ""),
          )
          .finally(() => setTranscribing((count) => Math.max(0, count - 1)));
      },
    });
    const taker = new TurnTaker(
      {
        text: setHeld,
        waiting: setSettle,
        hold: (hold) => voice.setHold(hold),
        send: (said) => {
          voice.chime();
          const { channel: current, members: team, send: post } =
            latest.current;
          void post(current.startsWith("dm:") ? said : addressSpoken(said, team));
        },
        learned: (pauses) => remember(RHYTHM_KEY, JSON.stringify(pauses)),
      },
      {
        now: () => performance.now(),
        setTimeout: (run, ms) => window.setTimeout(run, ms),
        clearTimeout: (handle) => window.clearTimeout(handle as number),
      },
      new Rhythm(rememberedRhythm()),
      patienceRef.current,
    );
    turn.current = taker;
    engine.current = voice;
    voice.setSpeakerMuted(speakerMutedRef.current);
    spokenUpTo.current = messages.at(-1)?.id ?? 0;
    void voice.start();
    return () => {
      taker.dispose();
      turn.current = null;
      setHeld("");
      setSettle(null);
      voice.stop();
      engine.current = null;
      setLevel(0);
      setMicPaused(false);
    };
    // The engine lives as long as the call; it reads the rest through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, ready?.ok, rpc, ttsUrl]);

  // Read new teammate replies in this chat aloud.
  useEffect(() => {
    const voice = engine.current;
    if (!voice) return;
    for (const message of messages) {
      if (message.id <= spokenUpTo.current) continue;
      spokenUpTo.current = message.id;
      if (message.channel !== channel || !message.text) continue;
      // A reminder isn't an answer to what you said, nor is talk between teammates.
      if (message.laterId || message.aside) continue;
      if (!members.some((member) => member.id === message.author)) continue;
      // An answer came: talking now is a new turn, not more of the last one.
      turn.current?.answered();
      voice.speak(ttsUrl(message.author, splitDetails(message.text).main));
    }
  }, [messages, channel, members, ttsUrl]);

  // Switching chats doesn't read out the other chat's backlog.
  useEffect(() => {
    engine.current?.stopSpeaking();
  }, [channel]);

  const leave = () => call.end();

  const speakerMutedRef = useRef(speakerMuted);
  speakerMutedRef.current = speakerMuted;
  const toggleSpeaker = () => {
    const next = !speakerMuted;
    setSpeakerMuted(next);
    engine.current?.setSpeakerMuted(next);
    remember(MUTE_KEY, next ? "1" : "0");
  };
  const toggleMic = () => {
    const next = !micPaused;
    setMicPaused(next);
    engine.current?.setMicPaused(next);
  };
  const setPatience = (next: Patience) => {
    setPatienceState(next);
    patienceRef.current = next;
    if (turn.current) turn.current.patience = next;
    remember(PATIENCE_KEY, next);
  };

  /** What you said that's waiting to be sent. */
  const caption = held;
  /** You're talking, or what you said is being turned into text. */
  const listening = state === "hearing" || transcribing > 0;

  return {
    on,
    leave,
    level,
    speakerMuted,
    toggleSpeaker,
    micPaused,
    toggleMic,
    state,
    detail,
    caption,
    listening,
    /** The wait before sending, while it runs. */
    settle,
    settling: settle !== null,
    /** Sends what you said without waiting; mid-sentence, once that piece is transcribed. */
    sendNow: () => {
      engine.current?.endTake();
      turn.current?.sendNow();
    },
    /** Throws away what you said before it's sent. */
    discard: () => turn.current?.clear(),
    patience,
    setPatience,
    ready,
  };
}
