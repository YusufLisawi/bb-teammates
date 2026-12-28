// Small pieces the chat page and the sidebar block both draw.
import {
  Fragment,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { Blob } from "./Blob.js";
import type { Member } from "../contract.js";
import type { Answer } from "../choices.js";
import { isImage, type SharedFile } from "../files.js";
import { workState, type WorkState } from "./data.js";

export { snippet } from "../snippet.js";

export function Avatar({
  member,
  system = false,
  size = 28,
  busy = false,
}: {
  member:
    | (Pick<Member, "name" | "color"> & {
        shape?: string | null;
        eyes?: string | null;
      })
    | undefined;
  system?: boolean;
  size?: number;
  busy?: boolean;
}) {
  if (member) {
    const blob = (
      <Blob
        name={member.name}
        color={member.color}
        shape={member.shape}
        eyes={member.eyes}
        size={size}
        busy={busy}
      />
    );
    if (!busy || size < 16) return blob;
    return (
      <span className="relative inline-flex shrink-0">
        {blob}
        <WorkingDots size={size} />
      </span>
    );
  }
  return (
    <span
      className="relative inline-grid shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"
      style={{ width: size, height: size }}
      aria-hidden
    >
      {system ? <Icon name="Info" className="size-3.5" /> : "?"}
    </span>
  );
}

/** "Thinking": a small orange pill of bouncing dots on a working teammate's avatar. */
function WorkingDots({ size }: { size: number }) {
  const height = Math.max(9, Math.round(size * 0.36));
  const dot = Math.max(2, Math.round(height * 0.28));
  return (
    <span
      role="status"
      aria-label="Working"
      className="absolute flex items-center justify-center rounded-full bg-orange-500 shadow-sm ring-2 ring-background"
      style={{
        height,
        width: height * 1.9,
        gap: Math.max(1, Math.round(dot * 0.6)),
        top: -Math.round(height * 0.3),
        right: -Math.round(height * 0.55),
      }}
    >
      <style>
        {
          "@keyframes team-think{0%,80%,100%{opacity:.35;transform:translateY(0)}40%{opacity:1;transform:translateY(-30%)}}@media (prefers-reduced-motion: reduce){[data-team-think]{animation:none!important;opacity:.9}}"
        }
      </style>
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          data-team-think
          className="rounded-full bg-white"
          style={{
            width: dot,
            height: dot,
            animation: `team-think 1.1s ${index * 0.16}s ease-in-out infinite`,
          }}
        />
      ))}
    </span>
  );
}

const STATE_LABEL: Record<WorkState, string> = {
  working: "Working",
  "needs-you": "Needs you",
  failed: "Failed",
  done: "Done",
  idle: "Idle",
};

export function StateDot({ state }: { state: WorkState }) {
  return (
    <span
      title={STATE_LABEL[state]}
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        state === "working" && "animate-pulse bg-blue-500",
        state === "needs-you" && "bg-amber-500",
        state === "failed" && "bg-red-500",
        state === "done" && "bg-emerald-500",
        state === "idle" && "bg-muted-foreground/40",
      )}
    />
  );
}

/** A thread a teammate opened, with its live status. */
/** What the server knows about a card's thread when the sidebar doesn't list it. */
export interface ThreadCardInfo {
  title: string;
  project: string | null;
  state: "working" | "needs-you" | "failed" | "done" | "archived" | "deleted";
}

/** A teammate's work thread in the chat: one compact line you can open. */
export function ThreadCard({
  thread,
  info,
  owner,
  onOpen,
}: {
  thread: PluginSidebarThread | undefined;
  info: ThreadCardInfo | undefined;
  /** Shown in the room, where several teammates' cards mix. */
  owner?: Member;
  onOpen: () => void;
}) {
  const archived = !thread && info?.state === "archived";
  const state: WorkState = thread
    ? workState(thread)
    : info && info.state !== "archived" && info.state !== "deleted"
      ? info.state
      : "idle";
  const title = thread?.displayTitle ?? info?.title ?? "A thread";
  const label = archived
    ? "Archived"
    : thread || info
      ? STATE_LABEL[state]
      : "Starting…";
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "flex w-full max-w-md items-center gap-2 rounded-xl border border-border/60 bg-muted/30 px-2.5 py-1.5 text-left text-[13px] transition-colors hover:bg-accent/60",
        archived && "opacity-70",
      )}
    >
      {owner ? <Avatar member={owner} size={16} /> : null}
      <StateDot state={state} />
      <span className="min-w-0 truncate font-medium">{title}</span>
      {info?.project ? (
        <span className="hidden shrink truncate text-xs text-muted-foreground sm:inline">
          {info.project}
        </span>
      ) : null}
      <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground">
        {label}
      </span>
    </button>
  );
}

const TOKEN =
  /(@thread:thr_[a-z0-9]+|@[\p{L}][\p{L}\d-]*|\*\*[^*\n]+\*\*|`[^`\n]+`|https?:\/\/[^\s)]+)/gu;

/** Chat text with @thread links, @Name highlights, **bold**, `code` and URLs. */
export function MessageText({
  text,
  threads,
  members,
  onOpenThread,
  onAccent = false,
}: {
  text: string;
  threads: Map<string, PluginSidebarThread>;
  members: readonly Member[];
  onOpenThread: (threadId: string) => void;
  /** Drawn on a colored bubble: @names in bold white instead of their color. */
  onAccent?: boolean;
}) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const token = match[0];
    const at = match.index ?? 0;
    const named =
      token.startsWith("@") && !token.startsWith("@thread:")
        ? members.find(
            (member) =>
              member.name.toLowerCase() === token.slice(1).toLowerCase(),
          )
        : undefined;
    if (at > last) parts.push(text.slice(last, at));
    if (token.startsWith("@thread:")) {
      const id = token.slice("@thread:".length);
      parts.push(
        <button
          key={at}
          type="button"
          onClick={() => onOpenThread(id)}
          className="mx-0.5 inline-flex max-w-[16rem] items-center gap-1 rounded-md bg-background/60 px-1.5 align-baseline text-[0.92em] underline-offset-2 hover:underline"
        >
          <Icon name="GitBranch" className="size-3" />
          <span className="truncate">
            {threads.get(id)?.displayTitle ?? "thread"}
          </span>
        </button>,
      );
    } else if (named) {
      parts.push(
        <span
          key={at}
          className="font-semibold"
          style={onAccent ? undefined : { color: named.color }}
        >
          {token}
        </span>,
      );
    } else if (token.startsWith("**")) {
      parts.push(<strong key={at}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`")) {
      parts.push(
        <code key={at} className="rounded bg-background/60 px-1 text-[0.9em]">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("http")) {
      parts.push(
        <a
          key={at}
          href={token}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2"
        >
          {token}
        </a>,
      );
    } else {
      parts.push(token);
    }
    last = at + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <Fragment>{parts}</Fragment>;
}

/**
 * Quick answers under a teammate's question, their pick first. One tap sends
 * it as your reply; what you picked stays, the rest goes.
 */
export function Choices({
  choices,
  answer,
  onChoose,
}: {
  choices: readonly string[];
  answer: Answer | undefined;
  /** Sends the answer; resolves false when it couldn't. */
  onChoose: (choice: string) => Promise<boolean>;
}) {
  const [sending, setSending] = useState<string | null>(null);
  // A double tap comes before the buttons are drawn as disabled.
  const sent = useRef(false);
  if (answer?.state === "passed") return null;
  const picked =
    answer?.state === "answered"
      ? choices.find((choice) => choice === answer.text)
      : undefined;
  // Answered in your own words: they're right below.
  if (answer?.state === "answered" && !picked) return null;
  if (picked)
    return (
      <div className="mb-0.5 mt-2 flex w-fit max-w-full items-center gap-1.5 text-[13px] text-muted-foreground">
        <Icon name="Check" className="size-3.5 shrink-0" />
        <span className="min-w-0">{picked}</span>
      </div>
    );
  const choose = async (choice: string) => {
    if (sent.current) return;
    sent.current = true;
    setSending(choice);
    if (await onChoose(choice)) return;
    sent.current = false;
    setSending(null);
  };
  return (
    <div
      role="group"
      aria-label="Quick answers"
      className="mb-0.5 mt-2.5 flex flex-wrap gap-2"
    >
      {choices.map((choice, index) => (
        <button
          key={choice}
          type="button"
          disabled={sending !== null}
          aria-busy={sending === choice}
          onClick={() => void choose(choice)}
          className={cn(
            "min-h-8 max-w-full rounded-lg border px-3 py-1 text-left text-[13px] font-medium leading-5 transition-[background-color,opacity,transform] duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-muted motion-reduce:transition-none pointer-coarse:min-h-11 pointer-coarse:px-4",
            index === 0
              ? "border-transparent bg-primary text-primary-foreground hover:bg-primary/90"
              : "border-border bg-background text-foreground hover:bg-accent",
            sending !== null && sending !== choice && "opacity-40",
            sending === choice && "opacity-70",
          )}
        >
          {choice}
        </button>
      ))}
    </div>
  );
}

/** Files and pictures a teammate shared, in the order they shared them. */
export function SharedFiles({
  files,
  fileUrl,
  onOpen,
}: {
  files: readonly SharedFile[];
  /** Where to load a file from: inline for a picture, or as a download. */
  fileUrl: (path: string) => string;
  onOpen: (file: SharedFile) => void;
}) {
  // Neighbours of a kind go together: pictures side by side, files as a list.
  const runs: SharedFile[][] = [];
  for (const file of files) {
    const run = runs.at(-1);
    if (run && run[0]!.image === file.image) run.push(file);
    else runs.push([file]);
  }
  return runs.map((run, index) =>
    run[0]!.image ? (
      <div key={index} className="my-2 flex flex-wrap items-start gap-2">
        {run.map((file, at) => (
          <Picture
            key={`${at}-${file.path}`}
            file={file}
            alone={run.length === 1}
            url={`${fileUrl(file.path)}&inline=1`}
            onOpen={() => onOpen(file)}
          />
        ))}
      </div>
    ) : (
      <div key={index} className="my-2 flex max-w-sm flex-col gap-1.5">
        {run.map((file, at) => (
          <FileCard
            key={`${at}-${file.path}`}
            path={file.path}
            title={file.caption}
            previewUrl={
              isImage(file.path) ? `${fileUrl(file.path)}&inline=1` : undefined
            }
            downloadUrl={fileUrl(file.path)}
            onOpen={() => onOpen(file)}
          />
        ))}
      </div>
    ),
  );
}

/** A picture in a message: its caption under it, a tap opens it in the side panel. */
function Picture({
  file,
  alone,
  url,
  onOpen,
}: {
  file: SharedFile;
  alone: boolean;
  url: string;
  onOpen: () => void;
}) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  if (state === "failed")
    return (
      <span className="flex items-center gap-1.5 rounded-lg border border-border bg-background/70 px-2.5 py-1.5 text-xs text-muted-foreground">
        <Icon name="AlertTriangle" className="size-3.5 shrink-0" />
        {file.name} isn't there anymore
      </span>
    );
  return (
    <button
      type="button"
      onClick={onOpen}
      title={`Open ${file.name}`}
      aria-label={`Open ${file.caption ?? file.name}`}
      className="group/picture flex w-fit min-w-0 max-w-full cursor-pointer flex-col gap-1 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <img
        src={url}
        alt={file.caption ?? file.name}
        decoding="async"
        onLoad={() => setState("ready")}
        onError={() => setState("failed")}
        className={cn(
          // Over bb's Markdown image styles, and never wider than the bubble.
          "m-0 block w-auto max-w-full rounded-xl border border-border/60 bg-background/70 object-contain transition-[filter] group-hover/picture:brightness-95 motion-reduce:transition-none",
          alone ? "max-h-80" : "max-h-52",
          state === "loading" && "h-40 min-w-28 animate-pulse motion-reduce:animate-none",
        )}
      />
      {file.caption ? (
        // As wide as the picture, never the one making it wider.
        <span className="line-clamp-2 w-0 min-w-full px-0.5 leading-4 text-xs text-muted-foreground">
          {file.caption}
        </span>
      ) : null}
    </button>
  );
}

/** A file a teammate shared: open it in bb's side panel, or download it. */
export function FileCard({
  path,
  title = null,
  previewUrl,
  downloadUrl,
  onOpen,
}: {
  path: string;
  /** What to call it when that's more telling than its name. */
  title?: string | null;
  /** A picture's own thumbnail. */
  previewUrl?: string;
  downloadUrl: string;
  onOpen: () => void;
}) {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  const kind = dot > 0 ? name.slice(dot + 1).toUpperCase() : "File";
  return (
    <div className="flex items-center rounded-xl border border-border bg-background/70 pr-1.5 transition-colors hover:bg-background">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl py-2 pl-2.5 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        title={`Open ${name}`}
      >
        <span className="relative grid size-9 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
          <Icon name="FileText" className="size-4" />
          {previewUrl ? (
            <img
              src={previewUrl}
              alt=""
              loading="lazy"
              onError={(event) => event.currentTarget.remove()}
              className="absolute inset-0 m-0 size-full object-cover"
            />
          ) : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium leading-5">
            {title ?? name}
          </span>
          <span className="block truncate text-[11px] leading-4 text-muted-foreground">
            {title ? name : kind}
          </span>
        </span>
      </button>
      <a
        href={downloadUrl}
        download={name}
        aria-label={`Download ${name}`}
        title="Download"
        className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-10"
      >
        <Icon name="Download" className="size-4" />
      </a>
    </div>
  );
}

/** The team room's avatar: up to three teammates huddled together. */
export function RoomAvatar({
  members,
  size,
}: {
  members: readonly Member[];
  size: number;
}) {
  const few = members.slice(0, 3);
  const small = Math.round(size * 0.58);
  const spots = [
    { left: 0, top: size - small },
    { left: size - small, top: size - small },
    { left: (size - small) / 2, top: 0 },
  ];
  return (
    <span
      className="relative inline-block shrink-0"
      style={{ width: size, height: size }}
      aria-hidden
    >
      {few.map((member, index) => (
        <span key={member.id} className="absolute" style={spots[index]}>
          <Avatar member={member} size={small} />
        </span>
      ))}
    </span>
  );
}

/**
 * Highlights @Name mentions of teammates inside rendered Markdown. bb's
 * Markdown owns its DOM, so this marks names after it renders (and again if it
 * re-renders), skipping code, links and anything already marked.
 */
export function MentionHighlight({
  members,
  onOpen,
  children,
}: {
  members: readonly Member[];
  /** Clicking a mention opens that teammate (their profile). */
  onOpen?: (agentId: string) => void;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || members.length === 0) return;
    const colors = new Map(
      members.map((member) => [member.name.toLowerCase(), member.color]),
    );
    const names = members
      .map((member) => member.name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
      .join("|");
    const pattern = new RegExp(`@(${names})\\b`, "giu");
    // A separate non-global copy for testing: a global regex keeps state between calls.
    const probe = new RegExp(`@(${names})\\b`, "iu");
    const mark = () => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) =>
          node.parentElement?.closest("code, pre, a, [data-team-mention]") ||
          !probe.test(node.nodeValue ?? "")
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT,
      });
      const nodes: Text[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        nodes.push(node as Text);
      for (const node of nodes) {
        const text = node.nodeValue ?? "";
        const fragment = document.createDocumentFragment();
        let last = 0;
        for (const match of text.matchAll(pattern)) {
          const at = match.index ?? 0;
          if (at > last) fragment.append(text.slice(last, at));
          const color = colors.get(match[1]!.toLowerCase()) ?? "currentColor";
          const chip = document.createElement("span");
          chip.dataset.teamMention = match[1]!.toLowerCase();
          chip.setAttribute("role", "button");
          chip.tabIndex = 0;
          chip.textContent = match[0];
          chip.style.cssText = `color:${color};background:color-mix(in srgb, ${color} 16%, transparent);font-weight:600;border-radius:6px;padding:0 4px;cursor:pointer;`;
          fragment.append(chip);
          last = at + match[0].length;
        }
        if (last < text.length) fragment.append(text.slice(last));
        node.replaceWith(fragment);
      }
    };
    mark();
    const observer = new MutationObserver(() => {
      observer.disconnect();
      mark();
      observer.observe(element, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
    observer.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [members]);
  const open = (target: EventTarget | null) => {
    const chip = (target as HTMLElement | null)?.closest?.(
      "[data-team-mention]",
    ) as HTMLElement | null;
    const name = chip?.dataset.teamMention;
    const member = name
      ? members.find((candidate) => candidate.name.toLowerCase() === name)
      : undefined;
    if (member && onOpen) onOpen(member.id);
  };
  return (
    <div
      ref={root}
      onClick={(event) => open(event.target)}
      onKeyDown={(event) => {
        if (event.key === "Enter") open(event.target);
      }}
    >
      {children}
    </div>
  );
}
