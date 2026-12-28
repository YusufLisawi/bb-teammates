// A teammate's reminders and recurring jobs: the bb automations aimed at
// their thread, with when they next run and quick actions.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { describeCron } from "../cron.js";
import { useCatchUp, useTeamRpc } from "./data.js";

export interface Schedule {
  id: string;
  agentId: string;
  name: string;
  enabled: boolean;
  kind: "once" | "schedule" | "other";
  runAt: number | null;
  cron: string | null;
  timezone: string | null;
  prompt: string;
  nextRunAt: number | null;
  lastRunAt: number | null;
  runCount: number;
  lastRunStatus: string | null;
  lastError: string | null;
}

export function when(at: number): string {
  const date = new Date(at);
  const today = new Date();
  const tomorrow = new Date(Date.now() + 86_400_000);
  const time = date.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  if (date.toDateString() === today.toDateString()) return `today ${time}`;
  if (date.toDateString() === tomorrow.toDateString())
    return `tomorrow ${time}`;
  return `${date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}

export function relative(at: number): string {
  const minutes = Math.round((at - Date.now()) / 60_000);
  if (Math.abs(minutes) < 1) return "now";
  if (minutes > 0)
    return minutes < 60
      ? `in ${minutes}m`
      : minutes < 24 * 60
        ? `in ${Math.round(minutes / 60)}h`
        : `in ${Math.round(minutes / 1440)}d`;
  const ago = -minutes;
  return ago < 60
    ? `${ago}m ago`
    : ago < 24 * 60
      ? `${Math.round(ago / 60)}h ago`
      : `${Math.round(ago / 1440)}d ago`;
}

export type State = "active" | "paused" | "done" | "failed";

/** The "[chat: dm:mia]" tag in front says where the reply goes; people don't need to see it. */
const CHAT_TAG = /^\s*\[chat:[^\]]*\]\s*/iu;
const splitPrompt = (prompt: string) => {
  const tag = CHAT_TAG.exec(prompt)?.[0] ?? "";
  return { tag: tag.trim(), text: prompt.slice(tag.length) };
};

/** A textarea that grows with its text. */
function Grow({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight + 2, 360)}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      aria-label={label}
      value={value}
      rows={3}
      onChange={(event) => onChange(event.target.value)}
      className="w-full resize-none rounded-xl bg-background px-3 py-2 text-xs leading-relaxed outline-none ring-1 ring-border focus:ring-ring/60"
    />
  );
}

export function stateOf(schedule: Schedule): State {
  if (schedule.lastRunStatus === "failed" && !schedule.nextRunAt)
    return "failed";
  if (schedule.kind === "once" && schedule.runCount > 0 && !schedule.nextRunAt)
    return "done";
  return schedule.enabled ? "active" : "paused";
}

function Action({
  label,
  icon,
  onClick,
  danger,
}: {
  label: string;
  icon: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        "grid size-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-background pointer-coarse:size-10",
        danger ? "hover:text-destructive" : "hover:text-foreground",
      )}
    >
      <Icon name={icon} className="size-3.5" />
    </button>
  );
}

/** Upcoming first, then paused, then finished one-offs. */
const ORDER: Record<State, number> = {
  active: 0,
  paused: 1,
  failed: 2,
  done: 3,
};

/** One teammate's reminders and jobs, or everyone's (null), kept fresh while shown. */
export function useSchedules(agentId: string | null) {
  const rpc = useTeamRpc();
  const [list, setList] = useState<Schedule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (cause: unknown) =>
    setError(cause instanceof Error ? cause.message : String(cause));

  const load = useCallback(() => {
    rpc.call("agent_automations", { agentId }).then((result) => {
      setList(
        [...result.automations].sort(
          (a, b) =>
            ORDER[stateOf(a)] - ORDER[stateOf(b)] ||
            (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity),
        ),
      );
      setError(null);
    }, fail);
  }, [rpc, agentId]);

  useEffect(() => {
    load();
    const timer = window.setInterval(() => !document.hidden && load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load]);
  useCatchUp(load);

  const act = (id: string, action: "pause" | "resume" | "run" | "delete") => {
    if (action === "delete")
      setList((current) => current?.filter((item) => item.id !== id) ?? null);
    rpc.call("automation_action", { id, action }).then(load, (cause) => {
      load();
      fail(cause);
    });
  };

  /** True once it's saved. */
  const save = (id: string, name: string, prompt: string) =>
    rpc.call("automation_update", { id, name, prompt }).then(
      () => {
        setList(
          (current) =>
            current?.map((item) =>
              item.id === id ? { ...item, name, prompt } : item,
            ) ?? null,
        );
        load();
        return true;
      },
      (cause: unknown) => {
        fail(cause);
        return false;
      },
    );

  return { list, error, act, save };
}

type Editing = { name: string; text: string; tag: string };

export function ScheduleRow({
  schedule,
  lead,
  owner,
  act,
  save,
}: {
  schedule: Schedule;
  /** Instead of the state icon: whose it is, on a page that shows everyone's. */
  lead?: ReactNode;
  owner?: string;
  act: ReturnType<typeof useSchedules>["act"];
  save: ReturnType<typeof useSchedules>["save"];
}) {
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);
  const state = stateOf(schedule);
  const plan =
    schedule.kind === "schedule" && schedule.cron
      ? describeCron(schedule.cron)
      : schedule.kind === "once" && schedule.runAt
        ? `Once, ${when(schedule.runAt)}`
        : "Scheduled";
  const status =
    state === "active" && schedule.nextRunAt
      ? `Next ${relative(schedule.nextRunAt)}`
      : state === "paused"
        ? "Paused"
        : state === "done"
          ? `Ran ${schedule.lastRunAt ? relative(schedule.lastRunAt) : ""}`
          : state === "failed"
            ? "Failed"
            : "";

  const submit = () => {
    if (!editing || !editing.name.trim() || !editing.text.trim()) return;
    setSaving(true);
    const prompt = `${editing.tag ? `${editing.tag} ` : ""}${editing.text.trim()}`;
    void save(schedule.id, editing.name.trim(), prompt)
      .then((saved) => saved && setEditing(null))
      .finally(() => setSaving(false));
  };

  return (
    <div
      className={cn(
        "group flex items-start gap-3 rounded-2xl bg-muted/40 px-3 py-2.5 transition-colors hover:bg-muted/70 pointer-coarse:flex-wrap",
        (state === "done" || state === "paused") && "opacity-70",
      )}
    >
      {lead ?? (
        <span
          className={cn(
            "mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl",
            state === "failed"
              ? "bg-red-500/15 text-red-500"
              : state === "active"
                ? "bg-primary/10 text-foreground"
                : "bg-muted text-muted-foreground",
          )}
        >
          <Icon
            name={
              state === "done"
                ? "CircleCheck"
                : state === "failed"
                  ? "CircleX"
                  : schedule.kind === "schedule"
                    ? "Repeat"
                    : "Clock"
            }
            className="size-4"
          />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-sm font-medium">{schedule.name}</span>
          <span
            className={cn(
              "ml-auto shrink-0 text-[11px]",
              state === "active"
                ? "text-foreground/80"
                : state === "failed"
                  ? "text-red-500"
                  : "text-muted-foreground",
            )}
          >
            {status}
          </span>
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {owner ? `${owner} · ` : ""}
          {plan}
          {!owner && schedule.kind === "schedule" && schedule.timezone
            ? ` · ${schedule.timezone.split("/").pop()?.replace(/_/gu, " ")}`
            : ""}
        </span>
        {editing ? (
          <span className="mt-2 flex flex-col gap-1.5">
            <input
              value={editing.name}
              onChange={(event) =>
                setEditing({ ...editing, name: event.target.value })
              }
              aria-label="Name"
              className="h-8 w-full rounded-lg bg-background px-2.5 text-xs outline-none ring-1 ring-border focus:ring-ring/60"
            />
            <Grow
              label="What to do"
              value={editing.text}
              onChange={(text) => setEditing({ ...editing, text })}
            />
            <span className="flex justify-end gap-1">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="h-7 rounded-lg px-2.5 text-xs text-muted-foreground hover:bg-background hover:text-foreground pointer-coarse:h-9"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={
                  saving || !editing.name.trim() || !editing.text.trim()
                }
                className="h-7 rounded-lg bg-foreground px-2.5 text-xs font-medium text-background disabled:opacity-50 pointer-coarse:h-9"
              >
                Save
              </button>
            </span>
          </span>
        ) : schedule.prompt && !owner ? (
          <span className="mt-0.5 block truncate text-xs text-foreground/70">
            {splitPrompt(schedule.prompt).text.replace(/\s+/gu, " ")}
          </span>
        ) : null}
        {state === "failed" && schedule.lastError ? (
          <span className="mt-1 block text-xs text-red-500">
            {schedule.lastError}
          </span>
        ) : null}
      </span>
      {/* Editing uses the whole row. */}
      {editing ? null : (
        <span
          className={cn(
            "flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100",
            "pointer-coarse:-mt-2 pointer-coarse:w-full pointer-coarse:gap-1 pointer-coarse:pl-9 pointer-coarse:opacity-100",
            confirm && "opacity-100",
          )}
        >
          <Action
            label="Edit"
            icon="Edit"
            onClick={() =>
              setEditing({
                name: schedule.name,
                ...splitPrompt(schedule.prompt),
              })
            }
          />
          {state !== "done" ? (
            <Action
              label="Run now"
              icon="Play"
              onClick={() => act(schedule.id, "run")}
            />
          ) : null}
          {state === "active" ? (
            <Action
              label="Pause"
              icon="Pause"
              onClick={() => act(schedule.id, "pause")}
            />
          ) : null}
          {state === "paused" ? (
            <Action
              label="Resume"
              icon="Repeat"
              onClick={() => act(schedule.id, "resume")}
            />
          ) : null}
          {confirm ? (
            <button
              type="button"
              onClick={() => act(schedule.id, "delete")}
              className="h-7 rounded-lg bg-destructive/10 px-2 text-xs font-medium text-destructive pointer-coarse:h-9 pointer-coarse:px-3"
            >
              Delete?
            </button>
          ) : (
            <Action
              label="Delete"
              icon="Trash2"
              danger
              onClick={() => setConfirm(true)}
            />
          )}
        </span>
      )}
    </div>
  );
}

export function Schedules({
  agentId,
  name,
}: {
  agentId: string;
  name: string;
}) {
  const { list, error, act, save } = useSchedules(agentId);
  if (list === null && !error)
    return (
      <div
        className="h-14 animate-pulse rounded-2xl bg-muted/40"
        aria-label="Loading schedules"
      />
    );
  return (
    <div className="flex flex-col gap-1.5">
      {list?.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border px-4 py-5 text-center">
          <Icon name="Clock" className="mx-auto size-5 text-muted-foreground" />
          <div className="mt-2 text-sm">No schedules yet</div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            Ask {name}: “remind me tomorrow at 9 to…” or “every Monday, check…”
          </div>
        </div>
      ) : (
        list?.map((schedule) => (
          <ScheduleRow
            key={schedule.id}
            schedule={schedule}
            act={act}
            save={save}
          />
        ))
      )}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
