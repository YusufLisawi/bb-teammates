// The voice loop for an open Team chat. The browser listens and decides when
// you're talking: it learns the room's noise level, starts a take only on
// clear, sustained speech (keeping a short lead-in so the first word isn't
// clipped), closes it at a short pause and drops takes too short to be words.
// A take is only a piece of what you say: it's transcribed while you might
// still carry on, and the call decides when you've finished (see turns.ts).
// Teammates' replies play back one at a time and never start while you're
// talking; talking clearly over one stops it and keeps what you said. Nothing
// else is recorded while a reply plays, so the speakers can't answer themselves.
export type VoiceState =
  "off" | "connecting" | "listening" | "hearing" | "speaking" | "error";

const RATE = 16_000;
/** Speech is clearly above the room's own level: a multiple of it or a margin over it, whichever is higher. */
const SPEECH_OVER_FLOOR = 2.5;
const SPEECH_MARGIN = 0.01;
const SPEECH_MIN_RMS = 0.01;
/** A take starts when this many of the last few frames (~85 ms each) are speech; syllables dip in between. */
const START_FRAMES = 3;
const START_WINDOW = 4;
/** Kept from before a take starts, so its first syllable survives. */
const PREROLL_FRAMES = 5;
/**
 * Quiet that closes a take so it can be transcribed. It isn't the end of your
 * turn: that wait depends on how your words end (turns.ts).
 */
const TAKE_GAP_MS = 650;
/** Takes with less voiced audio than this are noise. A quick "yes" is about this long. */
const MIN_VOICED_MS = 300;
/**
 * A long monologue is sent for transcription in pieces as it goes: after this
 * long at the next breath, and at the latest at MAX_TAKE_MS (under the 30 s
 * a transcription accepts). The next piece starts at once.
 */
const SPLIT_AFTER_MS = 18_000;
const MAX_TAKE_MS = 26_000;
/**
 * Speech rises and falls with every syllable; a fan or an engine hums flat.
 * A take that stays this flat (std / mean of its levels) for STEADY_FRAMES is
 * noise and becomes the new background level. What you said before it is kept.
 */
const STEADY_CV = 0.15;
const STEADY_FRAMES = 18;
/** Talking over a reply: clearly louder than the room for about half a second. */
const BARGE_IN_MIN_RMS = 0.12;
const BARGE_IN_OVER_FLOOR = 5;
const BARGE_IN_FRAMES = 6;
/** The "sent" chime can't start a take of its own. */
const CHIME_DEAF_MS = 350;

export interface VoiceCallbacks {
  /** You started talking. */
  onSpeechStart(): void;
  /**
   * A take ended. `audio` is a 16 kHz mono WAV (base64), or null when it was
   * too short or only noise. `endedAt` is when your last word ended
   * (performance.now()), null for noise. `continuing` means you're still
   * talking and the next take started at once.
   */
  onTake(
    audio: string | null,
    info: { endedAt: number | null; continuing: boolean },
  ): void;
  onState(state: VoiceState, detail?: string): void;
  /** Mic loudness, 0–1, about 12 times a second (0 while the mic is paused). */
  onLevel?(level: number): void;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/** Averages the mic's native rate down to 16 kHz 16-bit PCM. */
function downsample(input: Float32Array, fromRate: number): Int16Array {
  const ratio = fromRate / RATE;
  const length = Math.floor(input.length / ratio);
  const output = new Int16Array(length);
  for (let index = 0; index < length; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.min(input.length, Math.floor((index + 1) * ratio));
    let sum = 0;
    for (let at = start; at < end; at += 1) sum += input[at]!;
    const sample = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    output[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return output;
}

function wav(frames: Int16Array[]): Uint8Array {
  const samples = frames.reduce((total, frame) => total + frame.length, 0);
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1)
      view.setUint8(offset + index, value.charCodeAt(index));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  let offset = 44;
  for (const frame of frames) {
    for (const sample of frame) {
      view.setInt16(offset, sample, true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

function rms(input: Float32Array): number {
  let sum = 0;
  for (const sample of input) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, input.length));
}

/**
 * A reply to read out: audio from the plugin's /tts route, or text the
 * browser speaks with its built-in voices (no provider, no cost).
 */
export type Utterance =
  | { url: string }
  | { text: string; voice: string | null; seed: number };

/** The browser's voices, best matches for the page's language first. */
export function browserVoices(): SpeechSynthesisVoice[] {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
  const all = window.speechSynthesis.getVoices();
  const lang = (navigator.language || "en").slice(0, 2).toLowerCase();
  const matching = all.filter((voice) => voice.lang.toLowerCase().startsWith(lang));
  return matching.length > 0 ? matching : all;
}

/** The teammate's chosen browser voice, or one picked by their place on the team. */
export function pickBrowserVoice(
  name: string | null,
  seed: number,
): SpeechSynthesisVoice | null {
  const voices = browserVoices();
  if (voices.length === 0) return null;
  return (
    (name ? voices.find((voice) => voice.name === name) : undefined) ??
    voices[Math.abs(seed) % voices.length]!
  );
}

export class VoiceEngine {
  private active = false;
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private queue: Utterance[] = [];
  /** The reply playing now, if any. */
  private audio: { stop(): void } | null = null;
  /** Replies wait while what you said hasn't been sent yet. */
  private hold = false;
  /** The room's background level, learned while nobody talks. */
  private floor = 0.003;
  private loud = 0;
  /** Recent frames, for the lead-in of the next take. */
  private recent: Int16Array[] = [];
  /** Speech or not, for the last few frames. */
  private window: boolean[] = [];
  private take: Int16Array[] | null = null;
  private voicedMs = 0;
  private quietMs = 0;
  private takeMs = 0;
  /** The take's recent frames, to tell a steady hum from speech. */
  private levels: Array<{ level: number; speech: boolean }> = [];
  /** No take starts before this (performance.now()). */
  private deafUntil = 0;
  /** Replies aren't played. */
  private speakerMuted = false;
  /** Nothing is heard or recorded. */
  private micPaused = false;

  constructor(private readonly callbacks: VoiceCallbacks) {}

  async start(): Promise<void> {
    if (this.active) return;
    this.active = true;
    this.callbacks.onState("connecting");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (error) {
      this.active = false;
      const name = error instanceof Error ? error.name : "";
      this.callbacks.onState(
        "error",
        name === "NotAllowedError"
          ? "Microphone access was blocked."
          : name === "NotFoundError"
            ? "No microphone found."
            : String(error),
      );
      return;
    }
    const context = new AudioContext();
    this.context = context;
    // Browsers start audio suspended until the page has been interacted with.
    await context.resume().catch(() => undefined);
    const source = context.createMediaStreamSource(this.stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const silent = context.createGain();
    silent.gain.value = 0;
    processor.onaudioprocess = (event) =>
      this.onAudio(event.inputBuffer.getChannelData(0), context.sampleRate);
    source.connect(processor);
    processor.connect(silent);
    silent.connect(context.destination);
    this.processor = processor;
    this.callbacks.onState("listening");
  }

  stop(): void {
    this.active = false;
    this.processor?.disconnect();
    this.processor = null;
    void this.context?.close();
    this.context = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.take = null;
    this.stopSpeaking();
    this.callbacks.onState("off");
  }

  setSpeakerMuted(muted: boolean): void {
    this.speakerMuted = muted;
    if (muted) this.stopSpeaking();
  }

  setMicPaused(paused: boolean): void {
    this.micPaused = paused;
    if (paused) {
      const talking = this.take !== null;
      this.take = null;
      this.window = [];
      this.levels = [];
      this.callbacks.onLevel?.(0);
      if (talking) this.callbacks.onTake(null, { endedAt: null, continuing: false });
      if (!this.audio) this.callbacks.onState("listening");
      this.play();
    }
  }

  /** Replies wait while this is on: what you said is still waiting to be sent. */
  setHold(hold: boolean): void {
    this.hold = hold;
    if (!hold) this.play();
  }

  /** Closes the take you're in now, as if you'd paused. False when you weren't talking. */
  endTake(): boolean {
    if (!this.take) return false;
    this.quietMs = 0;
    this.finish(false, performance.now());
    return true;
  }

  /** A soft two-note chime: what you said was sent. */
  chime(): void {
    const context = this.context;
    if (!context || this.speakerMuted || context.state !== "running") return;
    this.deafUntil = performance.now() + CHIME_DEAF_MS;
    const now = context.currentTime;
    const gain = context.createGain();
    gain.connect(context.destination);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.045, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
    for (const [frequency, at] of [
      [784, 0],
      [1175, 0.075],
    ] as const) {
      const tone = context.createOscillator();
      tone.type = "sine";
      tone.frequency.value = frequency;
      tone.connect(gain);
      tone.start(now + at);
      tone.stop(now + at + 0.16);
    }
  }

  /** Queues a spoken reply; it starts once you're not talking. */
  speak(utterance: Utterance): void {
    if (this.speakerMuted) return;
    this.queue.push(utterance);
    this.play();
  }

  stopSpeaking(): void {
    this.queue = [];
    if (this.audio) {
      const playing = this.audio;
      this.audio = null;
      playing.stop();
    }
    if (this.active)
      this.callbacks.onState(this.take ? "hearing" : "listening");
  }

  /** Starts the next reply, unless one is playing, you're talking, or you're mid-turn. */
  private play(): void {
    if (this.audio || this.take || this.hold || this.queue.length === 0) return;
    this.next();
  }

  private next(): void {
    const utterance = this.queue.shift();
    if (!utterance) {
      this.audio = null;
      if (this.active) this.callbacks.onState(this.take ? "hearing" : "listening");
      return;
    }
    this.loud = 0;
    this.recent = [];
    this.callbacks.onState("speaking");
    if ("url" in utterance) {
      const audio = new Audio(utterance.url);
      const playing = {
        stop: () => {
          audio.onended = null;
          audio.onerror = null;
          audio.pause();
        },
      };
      this.audio = playing;
      const done = () => {
        if (this.audio === playing) this.next();
      };
      audio.onended = done;
      audio.onerror = done;
      audio.play().catch(done);
      return;
    }
    if (!("speechSynthesis" in window)) {
      this.next();
      return;
    }
    const spoken = new SpeechSynthesisUtterance(utterance.text);
    const voice = pickBrowserVoice(utterance.voice, utterance.seed);
    if (voice) {
      spoken.voice = voice;
      spoken.lang = voice.lang;
    }
    const playing = {
      stop: () => {
        spoken.onend = null;
        spoken.onerror = null;
        window.speechSynthesis.cancel();
      },
    };
    this.audio = playing;
    const done = () => {
      if (this.audio === playing) this.next();
    };
    spoken.onend = done;
    spoken.onerror = done;
    window.speechSynthesis.speak(spoken);
  }

  /** A take starts with these frames. */
  private begin(frames: Int16Array[], voicedMs: number, frameMs: number): void {
    this.take = [...frames];
    this.voicedMs = voicedMs;
    this.quietMs = 0;
    this.takeMs = frames.length * frameMs;
    this.levels = [];
    this.callbacks.onState("hearing");
    this.callbacks.onSpeechStart();
  }

  /**
   * Hands the take over. `continuing`: you're still talking, so the next take
   * starts at once and you stay "hearing".
   */
  private finish(
    continuing: boolean,
    endedAt = performance.now() - this.quietMs,
  ): void {
    const take = this.take ?? [];
    const words = this.voicedMs >= MIN_VOICED_MS;
    this.levels = [];
    if (continuing) {
      this.take = [];
      this.voicedMs = 0;
      this.quietMs = 0;
      this.takeMs = 0;
    } else {
      this.take = null;
      this.callbacks.onState("listening");
    }
    this.callbacks.onTake(words ? toBase64(wav(take)) : null, {
      endedAt: words ? endedAt : null,
      continuing,
    });
    if (!continuing) this.play();
  }

  private onAudio(input: Float32Array, rate: number): void {
    if (!this.active || document.hidden) return;
    const level = rms(input);
    if (this.micPaused) return;
    this.callbacks.onLevel?.(Math.min(1, level * 8));
    const frameMs = (input.length / rate) * 1000;
    const frame = downsample(input, rate);

    if (this.audio) {
      // A reply is playing: only you clearly talking over it counts. One
      // quieter frame doesn't reset the count; it takes two.
      const threshold = Math.max(
        BARGE_IN_MIN_RMS,
        this.floor * BARGE_IN_OVER_FLOOR,
      );
      this.loud =
        level > threshold ? this.loud + 1 : Math.max(0, this.loud - 2);
      this.recent.push(frame);
      if (this.recent.length > BARGE_IN_FRAMES + 2) this.recent.shift();
      if (this.loud < BARGE_IN_FRAMES) return;
      // You talked over it: stop it, and keep what you've said so far.
      const said = this.recent;
      this.recent = [];
      this.window = [];
      this.stopSpeaking();
      this.begin(said, this.loud * frameMs, frameMs);
      return;
    }

    const speech =
      performance.now() >= this.deafUntil &&
      level >
        Math.max(
          SPEECH_MIN_RMS,
          this.floor * SPEECH_OVER_FLOOR,
          this.floor + SPEECH_MARGIN,
        );

    if (!this.take) {
      // The floor follows quiet quickly and noise slowly, so a fan raises it
      // over a few seconds but a word never does.
      if (!speech && performance.now() >= this.deafUntil)
        this.floor =
          level < this.floor
            ? this.floor * 0.8 + level * 0.2
            : this.floor * 0.98 + level * 0.02;
      this.recent.push(frame);
      if (this.recent.length > PREROLL_FRAMES) this.recent.shift();
      this.window.push(speech);
      if (this.window.length > START_WINDOW) this.window.shift();
      const voicedFrames = this.window.filter(Boolean).length;
      if (voicedFrames < START_FRAMES) return;
      const lead = this.recent;
      this.recent = [];
      this.window = [];
      this.begin(lead, voicedFrames * frameMs, frameMs);
      return;
    }

    this.levels.push({ level, speech });
    if (this.levels.length > STEADY_FRAMES) this.levels.shift();
    if (this.levels.length === STEADY_FRAMES) {
      const mean =
        this.levels.reduce((sum, frame) => sum + frame.level, 0) /
        STEADY_FRAMES;
      const spread = Math.sqrt(
        this.levels.reduce((sum, frame) => sum + (frame.level - mean) ** 2, 0) /
          STEADY_FRAMES,
      );
      if (mean > 0 && spread / mean < STEADY_CV) {
        // A steady hum, not a voice: it becomes the new background. What you
        // said before it started is kept; a take that was only hum is dropped.
        const humMs =
          this.levels.filter((frame) => frame.speech).length * frameMs;
        this.floor = mean;
        if (this.voicedMs - humMs >= MIN_VOICED_MS) {
          this.take.splice(Math.max(0, this.take.length - STEADY_FRAMES));
          this.voicedMs -= humMs;
          this.finish(false, performance.now() - STEADY_FRAMES * frameMs);
        } else {
          this.voicedMs = 0;
          this.finish(false);
        }
        return;
      }
    }

    this.take.push(frame);
    this.takeMs += frameMs;
    if (speech) {
      this.voicedMs += frameMs;
      this.quietMs = 0;
    } else {
      this.quietMs += frameMs;
    }
    if (this.quietMs >= TAKE_GAP_MS) this.finish(false);
    else if (
      this.takeMs >= MAX_TAKE_MS ||
      (this.takeMs >= SPLIT_AFTER_MS && !speech)
    )
      this.finish(true);
  }
}
