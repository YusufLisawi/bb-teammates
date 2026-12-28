// The message box: text with @mentions, dictation through bb's voice service
// (the mic), live voice (the waveform), and the teammate's context ring.
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { experimental_VoiceRecordingBar as VoiceRecordingBar } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Member } from "../contract.js";
import { Avatar, snippet } from "./bits.js";
import { ContextRing } from "./ContextRing.js";
import { MicIcon, ReplyIcon, WaveformIcon } from "./glyphs.js";
import { useDictation } from "./useDictation.js";
import { draftFor, saveDraft } from "./drafts.js";
import { WorkCard } from "./WorkCard.js";
import { AskDock } from "./Asks.js";
import { LaterDock } from "./Later.js";
import {
  filesFrom,
  type Attachments,
  type Uploaded,
} from "./useAttachments.js";
import type { useTeamRpc } from "./data.js";

// The box redraws on every key; these only when their own props change.
const WorkCardBox = memo(WorkCard);
const AskDockBox = memo(AskDock);
const LaterDockBox = memo(LaterDock);
const ContextRingBox = memo(ContextRing);

function RoundButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
    >
      {children}
    </button>
  );
}

export function Composer({
  rpc,
  members,
  placeholder,
  channel,
  scope,
  accent,
  agent,
  voiceReady,
  onLive,
  onSend,
  onOpenThread,
  onShowMessage,
  attachments,
  replyTo,
  onCancelReply,
}: {
  rpc: ReturnType<typeof useTeamRpc>;
  members: readonly Member[];
  placeholder: string;
  /** The chat it writes in: its draft is kept when you leave (drafts.ts). */
  channel: string;
  /** In a channel: its teammates, so the work card shows only theirs. */
  scope?: readonly string[];
  /** This chat's color: the teammate's, or the room's indigo. */
  accent: string;
  /** The teammate in a direct chat, for the context ring. */
  agent: Member | undefined;
  /** Live voice needs an ElevenLabs key; null while that's being checked. */
  voiceReady: { ok: boolean; message: string | null } | null;
  onLive: () => void;
  onSend: (text: string, files: Uploaded[]) => Promise<void>;
  onOpenThread: (threadId: string) => void;
  /** Scrolls the chat to a message. */
  onShowMessage: (messageId: number) => void;
  /** Files for the next message (drop, paste, +). */
  attachments: Attachments;
  /** The message being replied to, shown above the box. */
  replyTo: { author: string; text: string } | null;
  onCancelReply: () => void;
}) {
  const [focused, setFocused] = useState(false);
  const [text, setTextState] = useState(() => draftFor(channel).text);
  const setText = (next: string | ((value: string) => string)) =>
    setTextState((value) => {
      const result = typeof next === "function" ? next(value) : next;
      saveDraft(channel, { text: result });
      return result;
    });
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const word = /(?:^|\s)@([\p{L}\d-]*)$/iu.exec(text)?.[1];
  const suggestions =
    word === undefined
      ? []
      : members
          .filter((member) =>
            member.name.toLowerCase().startsWith(word.toLowerCase()),
          )
          .slice(0, 6);

  const picker = useRef<HTMLInputElement>(null);

  const send = async (value = text.trim()) => {
    const files = attachments.ready;
    if ((!value && files.length === 0) || sending || attachments.uploading)
      return;
    setSending(true);
    try {
      await onSend(value, files);
      setText("");
      attachments.clear();
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };

  const dictation = useDictation(rpc, (spoken, now) => {
    if (now) {
      void send(`${text.trim()} ${spoken}`.trim());
      return;
    }
    setText((value) =>
      value.trim() ? `${value.trimEnd()} ${spoken}` : spoken,
    );
    input.current?.focus();
  });

  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  }, [text]);

  useEffect(() => input.current?.focus(), [placeholder]);

  const mention = (name: string) => {
    setText((value) => value.replace(/@[\p{L}\d-]*$/iu, `@${name} `));
    input.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    )
      return;
    event.preventDefault();
    const only = suggestions[0];
    if (suggestions.length === 1 && only && word !== only.name.toLowerCase()) {
      mention(only.name);
      return;
    }
    void send();
  };

  const recording = dictation.state !== "idle";
  // While someone's answering here, the send button stops them (until you type).
  const responding = agent
    ? agent.busy
      ? [agent]
      : []
    : members.filter((member) => member.busy);
  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    setStopping(true);
    try {
      await Promise.all(
        responding.map((member) =>
          rpc.call("agent_stop", { agentId: member.id }),
        ),
      );
    } finally {
      setStopping(false);
    }
  };
  const canSend =
    (text.trim().length > 0 || attachments.ready.length > 0) &&
    !sending &&
    !attachments.uploading;

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = filesFrom(event.clipboardData);
    if (files.length === 0) return;
    // Pasting a screenshot attaches it; pasted text still goes in as text.
    if (!event.clipboardData.getData("text/plain")) event.preventDefault();
    attachments.add(files);
  };

  return (
    <div className="relative mx-auto w-full max-w-[54rem] px-3 pb-4 pt-1">
      {suggestions.length > 0 ? (
        <div
          className="absolute bottom-full left-3 mb-1 flex flex-wrap gap-1.5"
          style={{ animation: "team-pop 120ms ease-out" }}
        >
          {suggestions.map((member) => (
            <button
              key={member.id}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => mention(member.name)}
              className="flex items-center gap-1.5 rounded-full border border-border bg-popover px-2.5 py-1 text-xs shadow-sm hover:bg-accent"
            >
              <Avatar member={member} size={16} />
              {member.name}
              <span className="text-muted-foreground">{member.role}</span>
            </button>
          ))}
        </div>
      ) : null}
      {dictation.error ? (
        <div className="mb-1.5 px-4 text-center text-xs text-destructive">
          {dictation.error}
        </div>
      ) : null}

      <LaterDockBox channel={channel} onShow={onShowMessage} />
      <WorkCardBox
        agentId={agent?.id ?? null}
        only={scope}
        members={members}
        onOpenThread={onOpenThread}
      />
      <AskDockBox
        channel={channel}
        members={members}
        onOpenThread={onOpenThread}
      />
      <div
        className="rounded-[24px] border bg-muted/40 transition-[border-color,box-shadow,background-color] duration-200"
        style={{
          borderColor: focused
            ? `color-mix(in srgb, ${accent} 50%, transparent)`
            : "color-mix(in srgb, var(--border) 70%, transparent)",
          boxShadow: focused
            ? `0 0 0 3px color-mix(in srgb, ${accent} 12%, transparent)`
            : undefined,
        }}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setFocused(false);
        }}
      >
        {replyTo ? (
          <div className="flex items-center gap-2 pl-4 pr-2 pt-2 text-[13px]">
            <ReplyIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">
              <span className="text-muted-foreground">Replying to </span>
              <span className="font-medium">{replyTo.author}</span>
              <span className="text-muted-foreground">
                {"  "}
                {snippet(replyTo.text) || "an attachment"}
              </span>
            </span>
            <button
              type="button"
              onClick={onCancelReply}
              aria-label="Cancel reply"
              className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Icon name="X" className="size-3.5" />
            </button>
          </div>
        ) : null}
        {attachments.files.length > 0 ? (
          <div className="flex flex-wrap gap-2 px-3 pt-2.5">
            {attachments.files.map((file) => (
              <div
                key={file.key}
                title={file.error ?? file.name}
                className={cn(
                  "group relative flex h-14 items-center overflow-hidden rounded-xl border bg-background/70",
                  file.status === "error"
                    ? "border-destructive/60"
                    : "border-border/70",
                  file.preview ? "w-14" : "max-w-48 gap-2 px-2.5",
                )}
              >
                {file.preview ? (
                  <img
                    src={file.preview}
                    alt={file.name}
                    className="size-full object-cover"
                  />
                ) : (
                  <>
                    <Icon
                      name="FileText"
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-medium">
                        {file.name}
                      </span>
                      <span className="block text-[11px] text-muted-foreground">
                        {file.status === "error"
                          ? file.error
                          : `${Math.max(1, Math.round(file.size / 1024))} KB`}
                      </span>
                    </span>
                  </>
                )}
                {file.status === "uploading" ? (
                  <span className="absolute inset-0 grid place-items-center bg-background/50">
                    <span className="size-4 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => attachments.remove(file.key)}
                  aria-label={`Remove ${file.name}`}
                  className="absolute right-0.5 top-0.5 grid size-5 place-items-center rounded-full bg-foreground/80 text-background opacity-0 transition-opacity focus:opacity-100 group-hover:opacity-100"
                >
                  <Icon name="X" className="size-3" />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {recording ? (
          <div className="px-2 py-1.5">
            <VoiceRecordingBar
              isCompact={false}
              state={
                dictation.state === "transcribing"
                  ? "transcribing"
                  : "recording"
              }
              delivery="insert"
              stream={dictation.stream}
              microphoneWarning={null}
              submitIcon="ArrowUp"
              onConfirm={dictation.confirm}
              onSend={dictation.send}
              onCancel={dictation.cancel}
            />
          </div>
        ) : (
          <div className="flex items-end gap-1 py-1.5 pl-1.5 pr-1.5">
            <RoundButton
              label="Attach files or images"
              onClick={() => picker.current?.click()}
            >
              <Icon name="Plus" className="size-[18px]" />
            </RoundButton>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                attachments.add(Array.from(event.target.files ?? []));
                event.target.value = "";
              }}
            />
            <textarea
              ref={input}
              value={text}
              rows={1}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              placeholder={placeholder}
              aria-label={placeholder}
              className="max-h-44 min-h-8 flex-1 resize-none bg-transparent py-1.5 text-sm leading-5 outline-none placeholder:text-muted-foreground"
            />
            {agent ? (
              <ContextRingBox agentId={agent.id} busy={agent.busy} />
            ) : null}
            <RoundButton
              label={
                voiceReady && !voiceReady.ok
                  ? (voiceReady.message ?? "Live voice isn't available")
                  : "Live voice"
              }
              onClick={onLive}
              disabled={voiceReady !== null && !voiceReady.ok}
            >
              <WaveformIcon className="size-[18px]" />
            </RoundButton>
            <RoundButton label="Dictate" onClick={() => void dictation.start()}>
              <MicIcon className="size-[18px]" />
            </RoundButton>
            {responding.length > 0 && !canSend ? (
              <button
                type="button"
                onClick={() => void stop()}
                disabled={stopping}
                aria-label={`Stop ${responding.map((member) => member.name).join(" and ")}`}
                title={`Stop ${responding.map((member) => member.name).join(" and ")}`}
                className="ml-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-foreground text-background transition-[opacity,transform] duration-150 active:scale-95 disabled:opacity-50"
              >
                <span className="size-2.5 rounded-[2px] bg-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void send()}
                disabled={!canSend}
                aria-label="Send"
                className={cn(
                  "ml-0.5 grid size-8 shrink-0 place-items-center rounded-full transition-[background-color,opacity,transform] duration-150 active:scale-95",
                  canSend
                    ? "bg-foreground text-background"
                    : "bg-muted-foreground/25 text-muted-foreground",
                )}
              >
                <Icon name="ArrowUp" className="size-4" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
