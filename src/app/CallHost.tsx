// Runs the live call app-wide (mounted by the Team bridge) and, whenever its
// chat isn't on screen or you've minimized it, shows a small floating bar: who
// you're with, what's happening, mic, speaker, back to the chat, hang up.
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { Blob } from "./Blob.js";
import { TeamKeyframes } from "./LiveVoice.js";
import { RoomAvatar } from "./bits.js";
import { call, useCall } from "./call.js";
import { dmChannel, useRoom } from "./data.js";
import { HangUpIcon, MicIcon, SpeakerIcon } from "./glyphs.js";
import { useUi } from "./uiState.js";
import { useVoiceChat } from "./useVoiceChat.js";

const POSITION_KEY = "teammates:call-bar:v1";

function elapsed(since: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export function CallHost({
  onOpenChat,
}: {
  onOpenChat: (channel: string) => void;
}) {
  const { rpc } = useRoom();
  const state = useCall();
  useEffect(() => {
    rpc.call("voice_status", null).then(
      (status) => call.setReady({ ok: status.ready, message: status.message }),
      () => call.setReady({ ok: false, message: "Voice isn't available." }),
    );
  }, [rpc]);
  if (!state.channel) return null;
  return (
    <ActiveCall
      key={state.channel}
      channel={state.channel}
      minimized={state.minimized}
      startedAt={state.startedAt}
      onOpenChat={onOpenChat}
    />
  );
}

function ActiveCall({
  channel,
  minimized,
  startedAt,
  onOpenChat,
}: {
  channel: string;
  minimized: boolean;
  startedAt: number;
  onOpenChat: (channel: string) => void;
}) {
  const { members, messages, rpc, add, channels } = useRoom();
  const agent = members.find((member) => dmChannel(member.id) === channel);
  const groupName = channels.find((candidate) => candidate.id === channel)?.name;
  const send = async (text: string) => {
    add(
      await rpc.call("room_send", {
        channel,
        text,
        attachments: [],
        replyTo: null,
        spoken: true,
      }),
    );
  };
  const voice = useVoiceChat({ channel, agent, members, messages, rpc, send });
  // The chat page draws the full-screen call from this.
  useEffect(() => call.setVoice(voice));
  useEffect(() => () => call.setVoice(null), []);

  const { channel: viewing } = useUi();
  if (!minimized && viewing === channel) return null;
  return (
    <CallBar
      voice={voice}
      name={agent?.name ?? `#${groupName ?? "channel"}`}
      agent={agent}
      members={members}
      startedAt={startedAt}
      onExpand={() => {
        onOpenChat(channel);
        call.minimize(false);
      }}
    />
  );
}

function CallBar({
  voice,
  name,
  agent,
  members,
  startedAt,
  onExpand,
}: {
  voice: ReturnType<typeof useVoiceChat>;
  name: string;
  agent: ReturnType<typeof useRoom>["members"][number] | undefined;
  members: ReturnType<typeof useRoom>["members"];
  startedAt: number;
  onExpand: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Draggable; remembers where you left it (offset from the bottom-right corner).
  const [offset, setOffset] = useState<{ right: number; bottom: number }>(
    () => {
      try {
        const saved = JSON.parse(
          window.localStorage.getItem(POSITION_KEY) ?? "null",
        ) as { right: number; bottom: number } | null;
        if (
          saved &&
          Number.isFinite(saved.right) &&
          Number.isFinite(saved.bottom)
        )
          return saved;
      } catch {
        // Use the default spot.
      }
      return { right: 20, bottom: 20 };
    },
  );
  const drag = useRef<{
    x: number;
    y: number;
    right: number;
    bottom: number;
    moved: boolean;
  } | null>(null);
  const clamp = (value: number, max: number) =>
    Math.min(Math.max(8, value), Math.max(8, max));
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      ...offset,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) start.moved = true;
    setOffset({
      right: clamp(start.right - dx, window.innerWidth - 120),
      bottom: clamp(start.bottom - dy, window.innerHeight - 60),
    });
  };
  const onPointerUp = () => {
    if (drag.current?.moved)
      try {
        window.localStorage.setItem(POSITION_KEY, JSON.stringify(offset));
      } catch {
        // Only the remembered spot is lost.
      }
    drag.current = null;
  };

  const speaking = voice.state === "speaking";
  const level = voice.micPaused ? 0 : voice.level;
  const status = voice.micPaused
    ? "Mic paused"
    : speaking
      ? "Speaking"
      : voice.state === "error"
        ? "Voice problem"
        : voice.listening
          ? "Listening…"
          : voice.settling
            ? "Waiting for you"
            : voice.state === "connecting"
              ? "Starting the mic…"
              : agent?.busy
                ? "Thinking…"
                : "On call";
  const color = agent?.color ?? "#4f46e5";

  const button =
    "grid size-9 shrink-0 place-items-center rounded-full transition-[background-color,transform] duration-150 active:scale-95";

  return (
    <>
      <TeamKeyframes />
      <div
        data-team-motion
        role="region"
        aria-label={`Call with ${name}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        className="fixed z-[60] flex touch-none select-none items-center gap-2 rounded-full border border-border/80 bg-popover/95 py-1.5 pl-1.5 pr-2 text-popover-foreground shadow-xl backdrop-blur-md"
        style={{
          right: offset.right,
          bottom: offset.bottom,
          animation: "team-pop 180ms ease-out",
        }}
      >
        <button
          type="button"
          onClick={onExpand}
          title={`Back to ${name}`}
          className="flex min-w-0 items-center gap-2 rounded-full py-0.5 pl-0.5 pr-2 hover:bg-accent/60"
        >
          <span className="relative grid size-9 place-items-center">
            <span
              className="absolute inset-0 rounded-full"
              style={{
                background: `color-mix(in srgb, ${color} 22%, transparent)`,
                transform: `scale(${1 + level * 0.35})`,
                transition: "transform 120ms ease-out",
              }}
            />
            <span
              className="relative"
              style={
                speaking
                  ? { animation: "team-live-breathe 1.1s ease-in-out infinite" }
                  : undefined
              }
            >
              {agent ? (
                <Blob
                  name={agent.name}
                  color={agent.color}
                  shape={agent.shape}
                  eyes={agent.eyes}
                  size={30}
                  busy={agent.busy}
                />
              ) : (
                <RoomAvatar members={members} size={30} />
              )}
            </span>
          </span>
          <span className="flex min-w-0 flex-col text-left leading-tight">
            <span className="max-w-32 truncate text-[13px] font-medium">
              {name}
            </span>
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  voice.state === "error" ? "bg-destructive" : "bg-emerald-500",
                )}
              />
              <span className="tabular-nums">{elapsed(startedAt, now)}</span>
              <span className="max-w-24 truncate">· {status}</span>
            </span>
          </span>
        </button>
        {voice.caption ? (
          <button
            type="button"
            onClick={voice.sendNow}
            title={`Send now: “${voice.caption.slice(0, 80)}”`}
            className="h-9 shrink-0 rounded-full bg-foreground px-3 text-[12px] font-medium text-background transition-opacity hover:opacity-90 active:scale-95"
          >
            Send
          </button>
        ) : null}
        <button
          type="button"
          onClick={voice.toggleMic}
          aria-pressed={voice.micPaused}
          aria-label={voice.micPaused ? "Unpause the mic" : "Pause the mic"}
          title={voice.micPaused ? "Unpause the mic" : "Pause the mic"}
          className={cn(
            button,
            voice.micPaused
              ? "bg-foreground text-background"
              : "bg-muted hover:bg-accent",
          )}
        >
          <MicIcon off={voice.micPaused} className="size-4" />
        </button>
        <button
          type="button"
          onClick={voice.toggleSpeaker}
          aria-pressed={voice.speakerMuted}
          aria-label={
            voice.speakerMuted ? "Unmute their voice" : "Mute their voice"
          }
          title={voice.speakerMuted ? "Unmute their voice" : "Mute their voice"}
          className={cn(
            button,
            voice.speakerMuted
              ? "bg-foreground text-background"
              : "bg-muted hover:bg-accent",
          )}
        >
          <SpeakerIcon muted={voice.speakerMuted} className="size-4" />
        </button>
        <button
          type="button"
          onClick={onExpand}
          aria-label="Open the call"
          title="Open the call"
          className={cn(button, "bg-muted hover:bg-accent")}
        >
          <Icon name="Maximize2" fallback="ArrowUpRight" className="size-4" />
        </button>
        <button
          type="button"
          onClick={voice.leave}
          aria-label="End the call"
          title="End the call"
          className={cn(button, "bg-red-500 text-white hover:bg-red-600")}
        >
          <HangUpIcon className="size-4" />
        </button>
      </div>
    </>
  );
}
