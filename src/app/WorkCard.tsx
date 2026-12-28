// What a teammate is working on, sitting on top of the message box like bb's
// to-do card in threads. Folded: who, what's happening, which projects. Open:
// grouped by project, the threads they run (live status, what came of it) and
// the project's to-dos. In team-room it shows everyone's work.
import { useCallback, useEffect, useState } from "react";
import { useRealtime } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Member, TodoView, WorkItemView } from "../contract.js";
import { ROOM_CHANGED } from "../signals.js";
import { Avatar, RoomAvatar } from "./bits.js";
import { useCatchUp, useTeamRpc } from "./data.js";

const OPEN_KEY = "teammates:work-card-open:v1";

function ago(at: number): string {
  const minutes = Math.max(1, Math.round((Date.now() - at) / 60_000));
  return minutes < 60
    ? `${minutes}m`
    : minutes < 48 * 60
      ? `${Math.round(minutes / 60)}h`
      : `${Math.round(minutes / 1440)}d`;
}

function Spinner({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={cn("animate-spin", className)}
      aria-hidden
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeOpacity={0.2}
        strokeWidth={2}
      />
      <path
        d="M8 2a6 6 0 0 1 6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
      />
    </svg>
  );
}

function StatusIcon({ status }: { status: WorkItemView["status"] }) {
  switch (status) {
    case "running":
      return <Spinner className="size-4 text-blue-500" />;
    case "waiting":
      return (
        <span className="grid size-4 place-items-center rounded-full bg-amber-500/15 text-amber-500">
          <Icon name="Pause" className="size-2.5" />
        </span>
      );
    case "review":
      return <Icon name="CircleCheck" className="size-4 text-emerald-500" />;
    case "done":
      return (
        <Icon name="CircleCheck" className="size-4 text-muted-foreground/60" />
      );
    case "blocked":
      return <Icon name="AlertCircle" className="size-4 text-red-500" />;
    case "failed":
      return <Icon name="CircleX" className="size-4 text-red-500" />;
  }
}

/** The line under a work item's title: what's happening, or what came of it. */
function detail(item: WorkItemView): string {
  const note = item.note.replace(/\s+/gu, " ").trim();
  switch (item.status) {
    case "running":
      return `Working for ${ago(item.createdAt)}`;
    case "waiting":
      return "Needs your OK in the thread";
    case "blocked":
      return note ? `Stuck: ${note}` : "Stuck";
    case "failed":
      return note || "Failed";
    default:
      return note || "Finished";
  }
}

export function WorkCard({
  agentId,
  members,
  onOpenThread,
  only,
}: {
  /** One teammate's work, or everyone's (null). */
  agentId: string | null;
  /** In a channel: only its teammates' work. */
  only?: readonly string[];
  members: readonly Member[];
  onOpenThread: (threadId: string) => void;
}) {
  const rpc = useTeamRpc();
  const [work, setWork] = useState<WorkItemView[]>([]);
  const [todos, setTodos] = useState<TodoView[]>([]);
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });

  const load = useCallback(() => {
    rpc.call("work_list", { agentId }).then(
      (result) => {
        const mine = (item: { agentId: string }) =>
          !only || only.includes(item.agentId);
        setWork(result.work.filter(mine));
        setTodos(result.todos.filter(mine));
      },
      () => undefined,
    );
    // `only` changes identity each render; its contents are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, agentId, only?.join(",")]);
  useEffect(load, [load]);
  useRealtime(ROOM_CHANGED, load);
  useCatchUp(load);
  // "Working for 6m" keeps counting.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((value) => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const toggle = () =>
    setOpen((value) => {
      try {
        window.localStorage.setItem(OPEN_KEY, value ? "0" : "1");
      } catch {
        // Only the remembered state is lost.
      }
      return !value;
    });

  const setTodo = (todo: TodoView) => {
    setTodos((list) =>
      list.map((item) =>
        item.id === todo.id ? { ...item, done: !item.done } : item,
      ),
    );
    void rpc.call("todo_set", { id: todo.id, done: !todo.done });
  };

  /** Hides finished work and ticked to-dos right away; the server keeps them in history. */
  const dismiss = (workIds: string[], todoIds: string[]) => {
    if (workIds.length === 0 && todoIds.length === 0) return;
    setWork((list) => list.filter((item) => !workIds.includes(item.id)));
    setTodos((list) => list.filter((todo) => !todoIds.includes(todo.id)));
    rpc.call("work_dismiss", { workIds, todoIds }).then(load, load);
  };

  if (work.length === 0 && todos.length === 0) return null;

  const count = (status: WorkItemView["status"]) =>
    work.filter((item) => item.status === status).length;
  const running = count("running");
  const waiting = count("waiting");
  const stuck = count("blocked") + count("failed");
  const finished = count("review") + count("done");
  const openTodos = todos.filter((todo) => !todo.done).length;
  const clearable = {
    work: work
      .filter((item) => ["review", "done", "failed"].includes(item.status))
      .map((item) => item.id),
    todos: todos.filter((todo) => todo.done).map((todo) => todo.id),
  };
  const clearCount = clearable.work.length + clearable.todos.length;
  const summary = [
    running ? `${running} working` : null,
    waiting ? `${waiting} need${waiting === 1 ? "s" : ""} you` : null,
    stuck ? `${stuck} stuck` : null,
    !running && !waiting && !stuck && finished
      ? `${finished} finished recently`
      : null,
    openTodos ? `${openTodos} to-do${openTodos === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  const projects = [
    ...new Set([...work, ...todos].map((item) => item.projectName)),
  ];
  const owner = agentId
    ? members.find((member) => member.id === agentId)
    : undefined;
  const nameOf = (id: string | null) =>
    members.find((member) => member.id === id)?.name ?? id ?? "";
  // Active work first; finished work sinks to the bottom of its project.
  const rank: Record<WorkItemView["status"], number> = {
    waiting: 0,
    blocked: 1,
    failed: 2,
    running: 3,
    review: 4,
    done: 5,
  };

  return (
    <div className="mx-3 overflow-hidden rounded-t-[20px] border border-b-0 border-border/60 bg-muted/30 shadow-[0_-6px_18px_-12px_rgba(0,0,0,0.25)] backdrop-blur">
      <div className="flex items-center gap-1 pr-2 transition-colors hover:bg-accent/40">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="flex h-10 min-w-0 flex-1 items-center gap-2.5 pl-3.5 text-left"
        >
          {owner ? (
            <Avatar member={owner} size={18} busy={running > 0} />
          ) : (
            <RoomAvatar
              members={
                only ? members.filter((member) => only.includes(member.id)) : members
              }
              size={20}
            />
          )}
          <span className="min-w-0 flex-1 truncate text-[13px]">
            <span className="font-medium">{owner?.name ?? "Team"}</span>
            <span className="text-muted-foreground">
              {" "}
              · {summary.join(" · ")}
            </span>
          </span>
          {running > 0 && !open ? (
            <Spinner className="size-3.5 text-blue-500" />
          ) : null}
          <span className="hidden items-center gap-1 sm:flex">
            {projects.slice(0, 2).map((project) => (
              <span
                key={project}
                className="max-w-28 truncate rounded-full bg-background/70 px-2 py-0.5 text-[11px] text-muted-foreground ring-1 ring-border/60"
              >
                {project}
              </span>
            ))}
            {projects.length > 2 ? (
              <span className="text-[11px] text-muted-foreground">
                +{projects.length - 2}
              </span>
            ) : null}
          </span>
        </button>
        {open && clearCount > 0 ? (
          <button
            type="button"
            onClick={() => dismiss(clearable.work, clearable.todos)}
            title={`Clear ${clearCount} finished item${clearCount === 1 ? "" : "s"} from this list`}
            className="h-7 shrink-0 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-background/80 hover:text-foreground"
          >
            Clear done
          </button>
        ) : null}
        <button
          type="button"
          onClick={toggle}
          aria-label={open ? "Collapse" : "Expand"}
          className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground"
        >
          <Icon
            name="ChevronDown"
            className={cn(
              "size-4 transition-transform duration-200",
              open && "rotate-180",
            )}
          />
        </button>
      </div>

      <div
        className={cn(
          "grid transition-[grid-template-rows] duration-300 ease-out",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="max-h-80 overflow-y-auto border-t border-border/50 px-2 pb-2">
            {projects.map((project) => {
              const items = work
                .filter((item) => item.projectName === project)
                .sort(
                  (a, b) =>
                    rank[a.status] - rank[b.status] ||
                    b.updatedAt - a.updatedAt,
                );
              const list = todos
                .filter((todo) => todo.projectName === project)
                .sort((a, b) => Number(a.done) - Number(b.done));
              return (
                <section key={project} className="pt-2.5">
                  <div className="flex items-center gap-2 px-2 pb-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      {project}
                    </span>
                    <span className="h-px flex-1 bg-border/60" />
                  </div>
                  {items.map((item) => {
                    const finishedItem =
                      item.status === "done" || item.status === "review";
                    return (
                      <div
                        key={item.id}
                        className={cn(
                          "group flex w-full items-start gap-1 rounded-xl transition-colors hover:bg-accent/60",
                          item.status === "done" && "opacity-60",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            item.threadId && onOpenThread(item.threadId)
                          }
                          className="flex min-w-0 flex-1 items-start gap-2.5 py-1.5 pl-2 text-left"
                        >
                          <span className="mt-0.5 shrink-0">
                            <StatusIcon status={item.status} />
                          </span>
                          {!agentId ? (
                            <span className="mt-0.5 shrink-0">
                              <Avatar
                                member={members.find(
                                  (member) => member.id === item.agentId,
                                )}
                                size={16}
                              />
                            </span>
                          ) : null}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-medium">
                              {item.title}
                            </span>
                            <span
                              className={cn(
                                "block truncate text-xs",
                                item.status === "waiting"
                                  ? "text-amber-600 dark:text-amber-400"
                                  : item.status === "blocked" ||
                                      item.status === "failed"
                                    ? "text-red-500"
                                    : "text-muted-foreground",
                              )}
                            >
                              {detail(item)}
                            </span>
                          </span>
                          <span className="mt-0.5 shrink-0 text-[11px] text-muted-foreground">
                            {finishedItem ? `${ago(item.updatedAt)} ago` : null}
                          </span>
                        </button>
                        {item.status !== "running" ? (
                          <button
                            type="button"
                            onClick={() => dismiss([item.id], [])}
                            aria-label={`Clear "${item.title}"`}
                            title={
                              finishedItem || item.status === "failed"
                                ? "Clear from this list"
                                : "Close it and clear it from this list"
                            }
                            className="mr-1 mt-1 grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                          >
                            <Icon name="X" className="size-3.5" />
                          </button>
                        ) : (
                          <Icon
                            name="ChevronRight"
                            className="mr-2 mt-2 size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                          />
                        )}
                      </div>
                    );
                  })}
                  {list.map((todo) => (
                    <div
                      key={todo.id}
                      className={cn(
                        "group flex items-center gap-2.5 rounded-xl py-1.5 pl-2 pr-1 transition-colors hover:bg-accent/60",
                        todo.done && "opacity-60",
                      )}
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={todo.done}
                        aria-label={todo.text}
                        onClick={() => setTodo(todo)}
                        className={cn(
                          "grid size-4 shrink-0 place-items-center rounded-[5px] border-[1.5px] transition-colors",
                          todo.done
                            ? "border-emerald-500 bg-emerald-500 text-white"
                            : "border-muted-foreground/60 hover:border-foreground",
                        )}
                      >
                        {todo.done ? (
                          <Icon name="Check" className="size-3" />
                        ) : null}
                      </button>
                      {!agentId ? (
                        <Avatar
                          member={members.find(
                            (member) =>
                              member.id === (todo.forAgent ?? todo.agentId),
                          )}
                          size={16}
                        />
                      ) : null}
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate text-[13px]",
                          todo.done && "line-through",
                        )}
                      >
                        {todo.text}
                      </span>
                      {todo.forAgent && todo.forAgent !== agentId ? (
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          for {nameOf(todo.forAgent)}
                        </span>
                      ) : agentId && todo.agentId !== agentId ? (
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          from {nameOf(todo.agentId)}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => dismiss([], [todo.id])}
                        aria-label={`Remove "${todo.text}"`}
                        title="Remove this to-do"
                        className="grid size-6 shrink-0 place-items-center rounded-lg text-muted-foreground transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                      >
                        <Icon name="X" className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
