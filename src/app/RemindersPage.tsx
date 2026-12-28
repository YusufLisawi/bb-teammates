// Your reminders in one place: messages you saved for later in any chat, and
// what you asked teammates to remind you of. Their own jobs stay folded below.
// Opened from the team in the sidebar, where the row shows what's waiting.
import { useEffect, useState, type ReactNode } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Later } from "../contract.js";
import { remindsUser } from "../cron.js";
import { Avatar } from "./bits.js";
import { subPathFor, useRoom } from "./data.js";
import { LaterMenus, LaterRow } from "./Later.js";
import { ScheduleRow, stateOf, useSchedules, type Schedule } from "./Schedules.js";
import { WithChats } from "./TeamBlock.js";
import { setUi } from "./uiState.js";

/** Its own page, opened from the Team block. */
export const REMINDERS_PANEL = "reminders";

function Group({
  title,
  count,
  tone,
  children,
}: {
  title: string;
  count: number;
  tone?: "waiting";
  children: ReactNode;
}) {
  if (count === 0) return null;
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="flex items-center gap-2 px-1 text-[13px] font-medium">
        {tone ? (
          <span aria-hidden className="size-1.5 rounded-full bg-amber-500" />
        ) : null}
        {title}
        <span className="font-normal tabular-nums text-muted-foreground">
          {count}
        </span>
      </h2>
      {children}
    </section>
  );
}

/** A list that stays out of the way until you open it. */
function Folded({
  title,
  count,
  note,
  children,
}: {
  title: string;
  count: number;
  note?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (count === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-7 items-center gap-1.5 self-start rounded-md px-1 text-[13px] text-muted-foreground hover:text-foreground pointer-coarse:h-10"
      >
        {title}
        <span className="tabular-nums">{count}</span>
        <Icon
          name="ChevronDown"
          className={cn(
            "size-3.5 transition-transform motion-reduce:transition-none",
            open && "rotate-180",
          )}
        />
      </button>
      {open ? (
        <>
          {note ? (
            <p className="px-1 pb-1 text-xs text-muted-foreground">{note}</p>
          ) : null}
          <ul className="flex flex-col gap-1.5">{children}</ul>
        </>
      ) : null}
    </div>
  );
}

type Coming =
  | { at: number; saved: Later; job?: undefined }
  | { at: number; job: Schedule; saved?: undefined };

export function RemindersPage() {
  const { later, members, loaded } = useRoom();
  const navigate = useBbNavigate();
  const { list, error, act, save } = useSchedules(null);
  useEffect(() => {
    setUi({ reminders: true });
    return () => setUi({ reminders: false });
  }, []);

  const member = (id: string) => members.find((other) => other.id === id);
  const face = (id: string) => {
    const who = member(id);
    return who ? (
      <span className="mt-0.5 shrink-0">
        <Avatar member={who} size={28} />
      </span>
    ) : undefined;
  };

  const open = later.filter((item) => item.doneAt === null);
  const waiting = open
    .filter((item) => item.reminded > 0)
    .sort((a, b) => a.dueAt - b.dueAt);
  const jobs = list ?? [];
  const isActive = (job: Schedule) => stateOf(job) === "active";
  const mine = jobs.filter((job) => remindsUser(job.name, job.prompt));
  const active = mine.filter(isActive);
  const coming: Coming[] = [
    ...open
      .filter((item) => item.reminded === 0)
      .map((saved) => ({ at: saved.dueAt, saved })),
    ...active
      .filter((job) => job.kind === "once")
      .map((job) => ({ at: job.nextRunAt ?? job.runAt ?? Infinity, job })),
  ].sort((a, b) => a.at - b.at);
  const repeating = active.filter((job) => job.kind !== "once");
  const old = mine.filter((job) => !isActive(job));
  // Finished one-offs of theirs are no use to you; paused or failed ones may be.
  const theirs = jobs.filter(
    (job) =>
      !remindsUser(job.name, job.prompt) &&
      (isActive(job) || job.kind !== "once" || stateOf(job) === "failed"),
  );

  const show = (item: Later) => {
    setUi({ showMessage: { channel: item.channel, id: item.messageId } });
    navigate.toPluginPanel("room", { subPath: subPathFor(item.channel) });
  };
  const saved = (item: Later) => (
    <LaterRow
      key={item.id}
      item={item}
      onShow={() => show(item)}
      lead={face(item.agentId)}
      owner={member(item.agentId)?.name}
      className="rounded-2xl bg-muted/40 py-1 pr-2 hover:bg-muted/70"
    />
  );
  const job = (item: Schedule) => (
    <li key={item.id}>
      <ScheduleRow
        schedule={item}
        lead={face(item.agentId)}
        owner={member(item.agentId)?.name ?? item.agentId}
        act={act}
        save={save}
      />
    </li>
  );

  const loading = !loaded || (list === null && !error);
  const nothing = open.length === 0 && active.length === 0;
  const LIST = "flex flex-col gap-1.5";
  return (
    <WithChats>
      <LaterMenus chat="reminders">
        <div className="h-full min-h-0 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 pb-12 pt-5">
            <Group title="Waiting for you" count={waiting.length} tone="waiting">
              <ul className={LIST}>{waiting.map(saved)}</ul>
            </Group>
            <Group title="Coming up" count={coming.length}>
              <ul className={LIST}>
                {coming.map((entry) =>
                  entry.saved ? saved(entry.saved) : job(entry.job),
                )}
              </ul>
            </Group>
            <Group title="Repeating" count={repeating.length}>
              <ul className={LIST}>{repeating.map(job)}</ul>
            </Group>
            {loading ? (
              <div
                aria-label="Loading reminders"
                className="h-14 animate-pulse rounded-2xl bg-muted/40"
              />
            ) : nothing && !error ? (
              <div className="py-12 text-center">
                <Icon
                  name="Clock"
                  className="mx-auto size-6 text-muted-foreground"
                />
                <p className="mt-3 text-sm">Nothing to remember right now</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Tap the clock on a message, or tell a teammate “remind me
                  tomorrow at 9”.
                </p>
              </div>
            ) : null}
            {error ? (
              <p role="alert" className="px-1 text-xs text-destructive">
                Couldn’t load your teammates’ reminders: {error}
              </p>
            ) : null}
            {old.length > 0 || theirs.length > 0 ? (
              <div className="flex flex-col gap-1">
                <Folded title="Finished reminders" count={old.length}>
                  {old.map(job)}
                </Folded>
                <Folded
                  title="Your agents’ own jobs"
                  count={theirs.length}
                  note="They run by themselves. Nothing for you to do."
                >
                  {theirs.map(job)}
                </Folded>
              </div>
            ) : null}
          </div>
        </div>
      </LaterMenus>
    </WithChats>
  );
}
