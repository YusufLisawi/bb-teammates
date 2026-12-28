// How full a teammate's context window is: a small ring in the composer that
// opens the same breakdown bb keeps for every thread, with Compact now and New
// chat.
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { useCatchUp, useTeamRpc } from "./data.js";

interface Context {
  usedTokens: number;
  windowTokens: number;
  autoCompactAtTokens: number | null;
  categories: Array<{ label: string; kind: string; tokens: number }>;
}

const SEGMENT_COLORS = [
  "#3b82f6",
  "#10b981",
  "#8b5cf6",
  "#f59e0b",
  "#ef4444",
  "#d4d4d8",
  "#06b6d4",
  "#ec4899",
];

function tokens(count: number): string {
  if (count >= 1_000_000)
    return `${(count / 1_000_000).toFixed(count % 1_000_000 === 0 ? 0 : 1)}M`;
  if (count >= 1_000)
    return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}K`;
  return String(count);
}

export function ContextRing({
  agentId,
  busy,
}: {
  agentId: string;
  busy: boolean;
}) {
  const rpc = useTeamRpc();
  const [context, setContext] = useState<Context | null>(null);
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState<"compact" | "fresh" | null>(null);
  const root = useRef<HTMLDivElement>(null);

  const asked = useRef(agentId);
  asked.current = agentId;
  const load = useCallback(() => {
    void rpc.call("agent_context", { agentId }).then(
      (result) => asked.current === agentId && setContext(result.context),
      () => undefined,
    );
  }, [rpc, agentId]);
  useEffect(() => {
    load();
    const timer = window.setInterval(() => !document.hidden && load(), 20_000);
    return () => window.clearInterval(timer);
  }, [load, busy]);
  useCatchUp(load);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) =>
      event.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const share =
    context && context.windowTokens > 0
      ? Math.min(1, context.usedTokens / context.windowTokens)
      : 0;
  const percent = Math.round(share * 100);
  const tone =
    share >= 0.85 ? "#ef4444" : share >= 0.6 ? "#f59e0b" : "currentColor";
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const used = (context?.categories ?? []).filter(
    (category) => category.kind === "used" && category.tokens > 0,
  );
  const free = (context?.categories ?? []).find(
    (category) => category.kind === "free",
  );

  const act = async (what: "compact" | "fresh") => {
    setWorking(what);
    try {
      if (what === "compact") await rpc.call("agent_compact", { agentId });
      else await rpc.call("agent_reset", { agentId });
      setOpen(false);
    } finally {
      setWorking(null);
    }
  };

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={context ? `Context ${percent}% full` : "Context"}
        title={context ? `Context ${percent}% full` : "No session yet"}
        className="grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <svg viewBox="0 0 22 22" className="size-[18px] -rotate-90" aria-hidden>
          <circle
            cx="11"
            cy="11"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.2}
            strokeWidth={2.5}
          />
          <circle
            cx="11"
            cy="11"
            r={radius}
            fill="none"
            stroke={tone}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeDasharray={`${Math.max(share * circumference, context ? 1.5 : 0)} ${circumference}`}
            style={{ transition: "stroke-dasharray 400ms ease" }}
          />
        </svg>
      </button>

      {open ? (
        <div
          className="absolute bottom-full right-0 z-30 mb-2 w-72 origin-bottom-right overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-xl"
          style={{ animation: "team-pop 140ms ease-out" }}
        >
          <div className="p-4">
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-semibold">Context</span>
              <span className="text-xs text-muted-foreground">
                {context ? `${percent}% full` : "No session yet"}
              </span>
            </div>
            {context ? (
              <>
                <div className="relative mt-3 flex h-2 overflow-hidden rounded-full bg-muted">
                  {used.map((category, index) => (
                    <span
                      key={category.label}
                      className="h-full first:rounded-l-full"
                      style={{
                        width: `${(category.tokens / context.windowTokens) * 100}%`,
                        background:
                          SEGMENT_COLORS[index % SEGMENT_COLORS.length],
                      }}
                    />
                  ))}
                  {context.autoCompactAtTokens ? (
                    <span
                      className="absolute inset-y-0 w-0.5 bg-foreground/70"
                      style={{
                        left: `${(context.autoCompactAtTokens / context.windowTokens) * 100}%`,
                      }}
                      title="Compacts automatically here"
                    />
                  ) : null}
                </div>
                <div className="mt-1.5 text-xs text-muted-foreground">
                  {tokens(context.usedTokens)} of {tokens(context.windowTokens)}{" "}
                  tokens
                </div>
                <ul className="mt-3 flex flex-col gap-1.5 text-[13px]">
                  {used.map((category, index) => (
                    <li
                      key={category.label}
                      className="flex items-center gap-2"
                    >
                      <span
                        className="size-2 rounded-full"
                        style={{
                          background:
                            SEGMENT_COLORS[index % SEGMENT_COLORS.length],
                        }}
                      />
                      <span className="flex-1 truncate">{category.label}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {tokens(category.tokens)}
                      </span>
                    </li>
                  ))}
                  {free ? (
                    <li className="flex items-center gap-2">
                      <span className="size-2 rounded-full bg-muted ring-1 ring-border" />
                      <span className="flex-1">Free space</span>
                      <span className="tabular-nums text-muted-foreground">
                        {tokens(free.tokens)}
                      </span>
                    </li>
                  ) : null}
                </ul>
                {context.autoCompactAtTokens ? (
                  <p className="mt-3 text-xs text-muted-foreground">
                    Compacts automatically at{" "}
                    {Math.round(
                      (context.autoCompactAtTokens / context.windowTokens) *
                        100,
                    )}
                    %.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">
                Their session starts with your next message.
              </p>
            )}
          </div>
          <div className="border-t border-border p-1">
            <button
              type="button"
              disabled={!context || working !== null}
              onClick={() => void act("compact")}
              className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-40"
            >
              <Icon name="Minimize2" className="size-4 text-muted-foreground" />
              {working === "compact" ? "Compacting…" : "Compact now"}
            </button>
            <button
              type="button"
              disabled={working !== null}
              onClick={() => void act("fresh")}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-40",
              )}
            >
              <Icon
                name="MessageSquarePlus"
                className="size-4 text-muted-foreground"
              />
              New chat
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
