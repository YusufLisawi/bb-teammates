// What a teammate is doing while they answer: one live line ("Searching the
// code for "ámbito de prueba"…") that opens into every step of the turn, from
// their thread's events. Replaces a bare "Responding…".
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Member } from "../contract.js";
import { Avatar } from "./bits.js";
import type { useTeamRpc } from "./data.js";

type Rpc = ReturnType<typeof useTeamRpc>;
interface Activity {
  threadId: string | null;
  startedAt: number | null;
  steps: {
    id: string;
    kind: string;
    text: string;
    detail: string | null;
    status: "running" | "done" | "failed";
    at: number;
  }[];
}

const OPEN_KEY = "teammates:activity-open:v1";
const POLL_MS = 1_500;

function elapsed(since: number | null, now: number): string {
  if (!since) return "";
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-block size-3 shrink-0 animate-spin rounded-full border-[1.5px] border-orange-500/25 border-t-orange-500",
        className,
      )}
    />
  );
}

/** Text that shimmers while it's live, like "Thinking" in chat apps. */
export function ShimmerStyle() {
  return (
    <style>
      {`.team-shimmer{background:linear-gradient(90deg,var(--muted-foreground) 0%,var(--muted-foreground) 35%,var(--foreground) 50%,var(--muted-foreground) 65%,var(--muted-foreground) 100%);background-size:250% 100%;-webkit-background-clip:text;background-clip:text;color:transparent!important;animation:team-shimmer 2.2s linear infinite}
@keyframes team-shimmer{from{background-position:120% 0}to{background-position:-120% 0}}
@media (prefers-reduced-motion: reduce){.team-shimmer{animation:none;color:var(--muted-foreground)!important;background:none}}`}
    </style>
  );
}

const PAST: [RegExp, string][] = [
  [/^Searching/u, "Searched"],
  [/^Reading/u, "Read"],
  [/^Fetching/u, "Fetched"],
  [/^Running/u, "Ran"],
  [/^Looking through/u, "Looked through"],
  [/^Looking at/u, "Looked at"],
  [/^Checking/u, "Checked"],
  [/^Using/u, "Used"],
  [/^Asking/u, "Asked"],
  [/^Starting/u, "Started"],
  [/^Continuing/u, "Continued"],
  [/^Editing/u, "Edited"],
  [/^Committing/u, "Committed"],
  [/^Pushing/u, "Pushed"],
];
/** "Searching the code" → "Searched the code", once it's done. */
const past = (text: string) => {
  for (const [pattern, word] of PAST)
    if (pattern.test(text)) return text.replace(pattern, word);
  return text;
};

/** Markdown marks out, one line. */
const plain = (text: string) =>
  text
    .replace(/[*_`#>]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

export function ActivityLine({
  member,
  rpc,
  showName,
  onOpenThread,
}: {
  member: Member;
  rpc: Rpc;
  /** In the room several teammates can be working; name each one. */
  showName: boolean;
  onOpenThread: (threadId: string) => void;
}) {
  const [activity, setActivity] = useState<Activity | null>(null);
  const [now, setNow] = useState(Date.now());
  const [stopping, setStopping] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    let alive = true;
    let timer: number | null = null;
    const load = () => {
      rpc
        .call("agent_activity", { agentId: member.id })
        .then(
          (next) => {
            if (alive) setActivity(next);
          },
          () => undefined,
        )
        .finally(() => {
          if (alive) timer = window.setTimeout(load, POLL_MS);
        });
    };
    load();
    const clock = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
      window.clearInterval(clock);
    };
  }, [rpc, member.id]);

  // New steps scroll into view unless you've scrolled up to read.
  const stepCount = activity?.steps.length ?? 0;
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 80)
      element.scrollTop = element.scrollHeight;
  }, [stepCount, open]);

  const toggle = () =>
    setOpen((value) => {
      try {
        window.localStorage.setItem(OPEN_KEY, value ? "0" : "1");
      } catch {
        // Only the remembered choice is lost.
      }
      return !value;
    });

  const steps = activity?.steps ?? [];
  const actions = steps.filter((step) => step.kind !== "note");
  const running = [...steps]
    .reverse()
    .find((step) => step.status === "running" && step.kind !== "note");
  const note = [...steps].reverse().find((step) => step.kind === "note");
  const latest = steps.at(-1);
  // A running step says the most; otherwise their latest note, then the last thing done.
  // A running step says the most; between steps, their latest note, else "Thinking".
  const headline =
    running?.text ?? (note && latest === note ? plain(note.text) : "Thinking");

  return (
    <div className="mt-4 flex max-w-[min(36rem,92%)] flex-col">
      <ShimmerStyle />
      <div className="group/line flex min-w-0 max-w-full items-center gap-1">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="group flex w-fit min-w-0 max-w-full items-center gap-2 rounded-lg py-0.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <Avatar member={member} size={18} />
          {showName ? (
            <span className="shrink-0 font-medium text-foreground/80">
              {member.name}
            </span>
          ) : null}
          <span className="team-shimmer min-w-0 truncate">
            {headline}
            <span className="inline-flex w-4 justify-start" aria-hidden>
              <span style={{ animation: "team-dot 1.2s infinite" }}>.</span>
              <span style={{ animation: "team-dot 1.2s .2s infinite" }}>.</span>
              <span style={{ animation: "team-dot 1.2s .4s infinite" }}>.</span>
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-muted-foreground/70">
            {activity?.startedAt ? (
              <span>· {elapsed(activity.startedAt, now)}</span>
            ) : null}
            {actions.length > 0 ? (
              <span>
                · {actions.length} step{actions.length === 1 ? "" : "s"}
              </span>
            ) : null}
            <Icon
              name="ChevronDown"
              className={cn(
                "size-3.5 transition-transform duration-200",
                open && "rotate-180",
              )}
            />
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            setStopping(true);
            rpc
              .call("agent_stop", { agentId: member.id })
              .finally(() => setStopping(false));
          }}
          disabled={stopping}
          aria-label={`Stop ${member.name}`}
          title={`Stop ${member.name}`}
          className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          <span className="size-2 rounded-[2px] bg-current" />
        </button>
      </div>

      {open ? (
        <div
          className="ml-[26px] mt-1.5 flex flex-col gap-1 pb-1"
          style={{ animation: "team-pop 140ms ease-out" }}
        >
          {steps.length === 0 ? (
            <span className="text-xs text-muted-foreground">Starting…</span>
          ) : null}
          <ol
            ref={list}
            className="flex max-h-72 flex-col gap-1 overflow-y-auto pr-1"
          >
            {steps.map((step) =>
              step.kind === "note" ? (
                <li
                  key={step.id}
                  className="py-0.5 text-xs leading-5 text-foreground/80"
                >
                  {plain(step.text)}
                </li>
              ) : (
                <li
                  key={step.id}
                  className="flex min-w-0 items-start gap-2 text-xs leading-5"
                >
                  <span className="mt-1 grid size-3 shrink-0 place-items-center">
                    {step.status === "running" ? (
                      <Spinner />
                    ) : step.status === "failed" ? (
                      <Icon name="X" className="size-3 text-red-500" />
                    ) : (
                      <Icon
                        name="Check"
                        className="size-3 text-muted-foreground/70"
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        "block truncate",
                        step.status === "running"
                          ? "team-shimmer"
                          : "text-muted-foreground",
                      )}
                    >
                      {step.status === "running" ? step.text : past(step.text)}
                    </span>
                    {step.detail ? (
                      <span
                        title={step.detail}
                        className="block truncate font-mono text-[11px] text-muted-foreground/60"
                      >
                        {step.detail}
                      </span>
                    ) : null}
                  </span>
                </li>
              ),
            )}
          </ol>
          {activity?.threadId ? (
            <button
              type="button"
              onClick={() => onOpenThread(activity.threadId!)}
              className="mt-0.5 flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <Icon name="ExternalLink" className="size-3" />
              Open {member.name}'s thread
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
