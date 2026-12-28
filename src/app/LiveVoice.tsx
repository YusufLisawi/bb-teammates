// Live voice: the chat steps back and the teammate takes the stage. Their blob
// breathes with your voice, the line under it says who's talking, and three
// buttons pause the mic, mute their voice, or end the call. What you said shows
// while it waits to be sent, with a bar for the wait, "Send now" (or Space) and
// "Clear"; "Wait for me" sets how patient that wait is.
import { useEffect, useMemo } from "react";
import { Icon } from "@/components/ui/icon";
import { splitDetails } from "../brief.js";
import { cn } from "@/lib/utils";
import type { Member, RoomMessage } from "../contract.js";
import { Blob } from "./Blob.js";
import { RoomAvatar } from "./bits.js";
import { HangUpIcon, MicIcon, SpeakerIcon } from "./glyphs.js";
import type { Voice } from "./call.js";
import type { Patience } from "./turns.js";

const PATIENCE_LABEL: Record<Patience, string> = {
  quick: "Quick",
  normal: "Normal",
  patient: "Patient",
};
const PATIENCE_HINT: Record<Patience, string> = {
  quick: "Sends soon after you stop",
  normal: "Waits a little when you trail off",
  patient: "Gives you long pauses to think",
};

/** The keyframes every Team animation uses, injected once. */
export function TeamKeyframes() {
  return (
    <style>
      {`@keyframes team-live-in{from{opacity:0}to{opacity:1}}
@keyframes team-live-rise{0%{opacity:0;transform:translateY(46%) scale(.38)}60%{opacity:1}100%{opacity:1;transform:translateY(0) scale(1)}}
@keyframes team-live-ring{0%{opacity:0;transform:scale(.6)}100%{opacity:1;transform:scale(1)}}
@keyframes team-live-controls{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:translateY(0)}}
@keyframes team-live-breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.035)}}
@keyframes team-pop{from{opacity:0;transform:translateY(4px) scale(.97)}to{opacity:1;transform:none}}
@keyframes team-settle{from{width:0}to{width:100%}}
@keyframes team-dot{0%,100%{opacity:.25}50%{opacity:1}}
@media (prefers-reduced-motion: reduce){[data-team-motion]{animation:none!important;transition:none!important}}`}
    </style>
  );
}

const STATUS: Record<Voice["state"], string> = {
  off: "",
  connecting: "Starting the mic…",
  listening: "Listening",
  hearing: "Listening…",
  speaking: "Speaking",
  error: "Voice problem",
};

function Control({
  label,
  active,
  danger,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={cn(
        "grid size-14 place-items-center rounded-full transition-[background-color,transform] duration-150 active:scale-95",
        danger
          ? "bg-red-500 text-white hover:bg-red-600"
          : active
            ? "bg-foreground text-background"
            : "bg-muted text-foreground hover:bg-accent",
      )}
    >
      {children}
    </button>
  );
}

export function LiveVoice({
  voice,
  onMinimize,
  agent,
  members,
  messages,
  channel,
}: {
  voice: Voice;
  /** Shrinks the call to the floating bar so the chat shows; it keeps running. */
  onMinimize: () => void;
  agent: Member | undefined;
  members: readonly Member[];
  messages: readonly RoomMessage[];
  channel: string;
}) {
  const color = agent?.color ?? "#4f46e5";
  const waiting = voice.caption !== "" || voice.state === "hearing";
  const sendNow = voice.sendNow;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onMinimize();
      // Space sends what you said now, unless a button or a field has focus.
      const target = event.target as HTMLElement | null;
      if (
        event.key === " " &&
        waiting &&
        !event.repeat &&
        !target?.closest("button, input, textarea, select, [contenteditable='true']")
      ) {
        event.preventDefault();
        sendNow();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onMinimize, sendNow, waiting]);
  const lastReply = useMemo(
    () =>
      [...messages]
        .reverse()
        .find(
          (message) =>
            message.channel === channel &&
            message.text &&
            !message.laterId &&
            !message.aside &&
            members.some((member) => member.id === message.author),
        ),
    [messages, channel, members],
  );
  const speaker = members.find((member) => member.id === lastReply?.author);
  // Your voice swells the rings; their voice gently pulses the blob.
  const level = voice.micPaused ? 0 : voice.level;
  const speaking = voice.state === "speaking";

  const thinking =
    Boolean(agent?.busy) && !speaking && !voice.caption && !voice.listening;
  const line = voice.micPaused
    ? "Mic paused"
    : speaking
      ? `${speaker?.name ?? agent?.name ?? "They're"} speaking`
      : voice.state === "error"
        ? `Voice problem${voice.detail ? `: ${voice.detail}` : ""}`
        : voice.listening
          ? "Listening…"
          : voice.settling
            ? "Still listening: carry on, or it sends"
            : thinking
              ? `${agent?.name ?? "They"} is thinking…`
              : STATUS[voice.state] || "Listening";

  return (
    <div
      data-team-motion
      className="absolute inset-0 z-20 flex flex-col items-center bg-background/90 backdrop-blur-md"
      style={{ animation: "team-live-in 220ms ease-out" }}
      role="dialog"
      aria-label={`Live voice with ${agent?.name ?? "the team"}`}
    >
      <button
        type="button"
        onClick={onMinimize}
        aria-label="Minimize the call"
        title="Minimize (Esc): the call keeps going"
        className="absolute left-4 top-4 flex h-9 items-center gap-1.5 rounded-full bg-muted/80 px-3 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Icon name="ChevronDown" className="size-4" />
        Minimize
      </button>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-8 px-6">
        <div
          className="relative grid place-items-center"
          style={{ width: 280, height: 280 }}
        >
          {[0, 1, 2].map((ring) => (
            <span
              key={ring}
              data-team-motion
              className="absolute rounded-full"
              style={{
                width: 150 + ring * 52,
                height: 150 + ring * 52,
                background: `color-mix(in srgb, ${color} ${18 - ring * 5}%, transparent)`,
                transform: `scale(${1 + level * (0.18 + ring * 0.1)})`,
                transition: "transform 120ms ease-out",
                animation: `team-live-ring 520ms ${120 + ring * 70}ms cubic-bezier(.2,.9,.3,1.15) both`,
              }}
            />
          ))}
          <div
            data-team-motion
            style={{
              animation:
                "team-live-rise 560ms cubic-bezier(.2,.9,.3,1.15) both",
            }}
          >
            <div
              data-team-motion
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
                  size={132}
                  busy={agent.busy}
                />
              ) : (
                <RoomAvatar members={members} size={132} />
              )}
            </div>
          </div>
        </div>

        <div
          className="flex max-w-lg flex-col items-center gap-2 text-center"
          data-team-motion
          style={{ animation: "team-live-controls 420ms 220ms ease-out both" }}
        >
          <div className="text-lg font-semibold">
            {agent?.name ?? `#${channel.replace(/^ch:/u, "")}`}
          </div>
          <div className="text-sm text-muted-foreground" aria-live="polite">
            {line}
          </div>
          <div className="mt-2 min-h-12 max-w-md text-[15px] leading-relaxed text-foreground/85">
            {voice.caption ? (
              <span>“{voice.caption}”</span>
            ) : speaking && lastReply ? (
              <span className="line-clamp-3">
                {splitDetails(lastReply.text)
                  .main.replace(/```[\s\S]*?```/gu, "")
                  .trim()}
              </span>
            ) : null}
          </div>
          {voice.caption ? (
            <div className="flex flex-col items-center gap-3">
              <span className="block h-0.5 w-40 overflow-hidden rounded-full bg-border">
                {voice.settle ? (
                  <span
                    key={`${voice.caption}:${voice.settle.total}:${voice.settle.left}`}
                    className="block h-full rounded-full"
                    style={{
                      background: color,
                      // Starts where the wait already is: it counts from your last word.
                      animation: `team-settle ${Math.round(voice.settle.total)}ms linear ${-Math.round(voice.settle.total - voice.settle.left)}ms forwards`,
                    }}
                  />
                ) : null}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={voice.sendNow}
                  title="Send what you said now (Space)"
                  className="h-8 rounded-full bg-foreground px-3.5 text-[13px] font-medium text-background transition-opacity hover:opacity-90 active:scale-[.98]"
                >
                  Send now
                </button>
                <button
                  type="button"
                  onClick={voice.discard}
                  title="Throw away what you said"
                  className="h-8 rounded-full px-3 text-[13px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  Clear
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div
        className="flex flex-col items-center gap-1.5 pb-5"
        data-team-motion
        style={{ animation: "team-live-controls 420ms 260ms ease-out both" }}
      >
        <div
          role="radiogroup"
          aria-label="Wait for me"
          className="flex items-center gap-0.5 rounded-full bg-muted/70 p-0.5 text-xs"
        >
          <span className="px-2 text-muted-foreground">Wait for me</span>
          {(["quick", "normal", "patient"] as const).map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={voice.patience === option}
              title={PATIENCE_HINT[option]}
              onClick={() => voice.setPatience(option)}
              className={cn(
                "h-6 rounded-full px-2.5 transition-colors",
                voice.patience === option
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {PATIENCE_LABEL[option]}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-muted-foreground">
          {PATIENCE_HINT[voice.patience]}
        </span>
      </div>
      <div
        className="flex items-center gap-5 pb-10"
        data-team-motion
        style={{ animation: "team-live-controls 420ms 300ms ease-out both" }}
      >
        <Control
          label={voice.micPaused ? "Unpause the mic" : "Pause the mic"}
          active={voice.micPaused}
          onClick={voice.toggleMic}
        >
          <MicIcon off={voice.micPaused} className="size-6" />
        </Control>
        <Control label="End" danger onClick={voice.leave}>
          <HangUpIcon className="size-7" />
        </Control>
        <Control
          label={voice.speakerMuted ? "Unmute their voice" : "Mute their voice"}
          active={voice.speakerMuted}
          onClick={voice.toggleSpeaker}
        >
          <SpeakerIcon muted={voice.speakerMuted} className="size-6" />
        </Control>
      </div>
    </div>
  );
}
