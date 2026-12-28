// The list of chats in the sidebar: one row per teammate (their direct chat),
// in their folders, then the channels.
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { AgentFolder, Member, RoomMessage } from "../contract.js";
import { ShimmerStyle } from "./Activity.js";
import { Avatar, RoomAvatar, snippet } from "./bits.js";
import { LaterIcon } from "./glyphs.js";
import {
  dmChannel,
  laterIn,
  timeLabel,
  unreadIn,
  type RoomSnapshot,
} from "./data.js";

function preview(
  message: RoomMessage | undefined,
  members: readonly Member[],
  showAuthor: boolean,
): string {
  if (!message) return "";
  const text = snippet(message.text);
  if (message.author === "you") return `You: ${text}`;
  if (message.author === "system" || !showAuthor) return text;
  const author =
    members.find((member) => member.id === message.author)?.name ??
    message.author;
  return `${author}: ${text}`;
}

/** "Has a question for you": what a chat's teammates are waiting on you for. */
function askLine(snapshot: RoomSnapshot, channel: string): string | null {
  const here = snapshot.asks.filter((ask) => ask.channel === channel);
  if (here.length === 0) return null;
  const questions = here.filter((ask) => ask.kind === "question").length;
  if (questions > 1) return `Has ${questions} questions for you`;
  if (questions === 1) return "Has a question for you";
  return here.some((ask) => ask.kind === "approval")
    ? "Waiting for your approval"
    : "Waiting for you";
}

function Badge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="absolute -bottom-1 -right-1 grid h-4 min-w-4 place-items-center rounded-full border-2 border-sidebar bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground">
      {count > 9 ? "9+" : count}
    </span>
  );
}

function Row({
  active,
  compact,
  avatar,
  title,
  subtitle,
  line,
  time,
  onOpen,
  dragId,
  live = false,
  quiet = null,
  asking = null,
  later,
}: {
  /** What you saved there to handle later: a small clock, amber once it's waiting for you. */
  later: { saved: number; waiting: number };
  /** They're waiting on you (a question, an approval): said instead of the line. */
  asking?: string | null;
  /** You turned their notifications down: a small bell says so. */
  quiet?: "needs" | "off" | null;
  /** The line is live ("Responding…"): it shimmers. */
  live?: boolean;
  active: boolean;
  compact: boolean;
  avatar: React.ReactNode;
  title: string;
  subtitle: string | null;
  line: string;
  time: string;
  onOpen: () => void;
  /** A teammate's id: the row can be dragged into a folder. */
  dragId?: string;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      draggable={dragId !== undefined}
      onDragStart={(event) => {
        if (!dragId) return;
        event.dataTransfer.setData(DRAG_TYPE, dragId);
        event.dataTransfer.effectAllowed = "move";
        dragging.set({ kind: "agent", id: dragId });
      }}
      onDragEnd={() => dragging.set(null)}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg px-2 text-left transition-colors hover:bg-sidebar-accent",
        compact ? "py-1" : "py-1.5",
        active && "bg-sidebar-accent",
      )}
    >
      {avatar}
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              compact ? "text-sm" : "text-sm font-semibold",
            )}
          >
            {title}
          </span>
          {later.saved > 0 ? (
            <span
              title={
                later.waiting > 0
                  ? `${later.waiting} waiting for you`
                  : `${later.saved} saved for later`
              }
              className={cn(
                "shrink-0 self-center",
                later.waiting > 0
                  ? "text-amber-600 dark:text-amber-500"
                  : "text-muted-foreground/70",
              )}
            >
              <LaterIcon className="size-3" />
            </span>
          ) : null}
          {quiet ? (
            <span
              title={
                quiet === "off"
                  ? "Notifications off"
                  : "Notifies only when they need you"
              }
              className="shrink-0 self-center text-muted-foreground/70"
            >
              <Icon
                name={quiet === "off" ? "BellOff" : "BellMinus"}
                fallback="Bell"
                className="size-3"
              />
            </span>
          ) : null}
          {time ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {time}
            </span>
          ) : null}
        </span>
        {subtitle && !compact ? (
          <span className="block truncate text-xs text-muted-foreground">
            {subtitle}
          </span>
        ) : null}
        {asking ? (
          <span className="flex items-center gap-1.5 truncate text-xs font-medium text-foreground">
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-amber-500" />
            <span className="truncate">{asking}</span>
          </span>
        ) : line ? (
          <span
            className={cn(
              "block truncate text-muted-foreground",
              live && "team-shimmer",
              compact ? "text-xs" : "text-xs text-foreground/75",
            )}
          >
            {line}
          </span>
        ) : null}
      </span>
    </button>
  );
}

const DRAG_TYPE = "application/x-team-agent";

/** What's being dragged (a teammate or a folder), so drop targets can show. */
type Dragged = { kind: "agent"; id: string } | { kind: "folder"; name: string };
const dragging = (() => {
  let value: Dragged | null = null;
  const listeners = new Set<(next: Dragged | null) => void>();
  return {
    set(next: Dragged | null) {
      value = next;
      for (const listener of listeners) listener(next);
    },
    get: () => value,
    use(): Dragged | null {
      const [state, setState] = useState(value);
      useEffect(() => {
        listeners.add(setState);
        return () => {
          listeners.delete(setState);
        };
      }, []);
      return state;
    },
  };
})();

/** What the list can do to folders; absent where the team's RPC isn't reachable. */
export interface FolderActions {
  /** Into a folder (null: the top), at `index` among the others there, or at the end. */
  move(agentId: string, folder: string | null, index?: number): void;
  /** A folder to `index` among the folders. */
  orderFolder(name: string, index: number): void;
  rename(from: string, to: string): Promise<void>;
  remove(name: string): void;
  openInstructions(folder: AgentFolder): void;
  addTeammate(folder: string): void;
}

const COLLAPSED_KEY = "teammates:folders-collapsed:v1";

function useCollapsed(): [Set<string>, (name: string) => void] {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(
        JSON.parse(
          window.localStorage.getItem(COLLAPSED_KEY) ?? "[]",
        ) as string[],
      );
    } catch {
      return new Set();
    }
  });
  const toggle = (name: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      try {
        window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {
        // Only the remembered state is lost.
      }
      return next;
    });
  return [collapsed, toggle];
}

function dropProps(
  actions: FolderActions | undefined,
  folder: string | null,
  setOver: (value: boolean) => void,
) {
  if (!actions) return {};
  return {
    onDragOver: (event: DragEvent) => {
      if (dragging.get()?.kind !== "agent") return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (event: DragEvent) => {
      const dragged = dragging.get();
      setOver(false);
      dragging.set(null);
      if (dragged?.kind !== "agent") return;
      event.preventDefault();
      actions.move(dragged.id, folder);
    },
  };
}

function FolderSection({
  folder,
  members,
  collapsed,
  onToggle,
  actions,
  busy,
  onFolderDrop,
  children,
}: {
  /** Another folder dropped on this one's header: before or after it. */
  onFolderDrop: (name: string, after: boolean) => void;
  folder: AgentFolder;
  members: readonly Member[];
  collapsed: boolean;
  onToggle: () => void;
  actions: FolderActions | undefined;
  busy: boolean;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [name, setName] = useState(folder.name);
  const [error, setError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [folderMark, setFolderMark] = useState<"before" | "after" | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setMenu(false);
        setConfirming(false);
      }
    };
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [menu]);

  const commitRename = async () => {
    const next = name.trim();
    if (!next || next === folder.name || !actions) {
      setRenaming(false);
      setName(folder.name);
      return;
    }
    try {
      await actions.rename(folder.name, next);
      setRenaming(false);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <div
      className={cn(
        "rounded-lg transition-colors",
        over && "bg-sidebar-accent/70 ring-1 ring-primary/40",
      )}
      {...dropProps(actions, folder.name, setOver)}
    >
      <div
        className="group/folder relative mt-1 flex h-7 items-center gap-1 px-2 text-xs text-muted-foreground"
        draggable={Boolean(actions) && !renaming}
        onDragStart={(event) => {
          event.dataTransfer.setData(DRAG_TYPE, folder.name);
          event.dataTransfer.effectAllowed = "move";
          dragging.set({ kind: "folder", name: folder.name });
        }}
        onDragEnd={() => dragging.set(null)}
        onDragOver={(event) => {
          const dragged = dragging.get();
          if (dragged?.kind !== "folder" || dragged.name === folder.name)
            return;
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          setFolderMark(
            event.clientY > rect.top + rect.height / 2 ? "after" : "before",
          );
        }}
        onDragLeave={() => setFolderMark(null)}
        onDrop={(event) => {
          const dragged = dragging.get();
          const mark = folderMark;
          setFolderMark(null);
          if (dragged?.kind !== "folder" || dragged.name === folder.name)
            return;
          event.preventDefault();
          event.stopPropagation();
          dragging.set(null);
          onFolderDrop(dragged.name, mark === "after");
        }}
      >
        {folderMark ? (
          <span
            className={cn(
              "pointer-events-none absolute inset-x-2 h-0.5 rounded-full bg-primary",
              folderMark === "before" ? "-top-1" : "-bottom-0.5",
            )}
          />
        ) : null}
        {renaming ? (
          <form
            className="flex flex-1 items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              void commitRename();
            }}
          >
            <Icon name="Folder" className="size-3.5 shrink-0" />
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              onBlur={() => void commitRename()}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setRenaming(false);
                  setName(folder.name);
                }
              }}
              maxLength={60}
              className="h-6 min-w-0 flex-1 rounded-md bg-background px-1.5 text-xs text-foreground outline-none ring-1 ring-border"
            />
          </form>
        ) : (
          <button
            type="button"
            onClick={onToggle}
            className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-foreground"
          >
            <Icon
              name={collapsed ? "ChevronRight" : "ChevronDown"}
              className="size-3 shrink-0"
            />
            <Icon
              name={collapsed ? "Folder" : "FolderOpen"}
              className="size-3.5 shrink-0"
            />
            <span className="truncate font-medium">{folder.name}</span>
            <span className="shrink-0 tabular-nums opacity-70">
              {members.length}
            </span>
            {collapsed && busy ? (
              <span className="ml-0.5 size-1.5 shrink-0 animate-pulse rounded-full bg-blue-500" />
            ) : null}
          </button>
        )}
        {actions && !renaming ? (
          <div ref={menuRef} className="relative flex items-center">
            <button
              type="button"
              onClick={() => actions.addTeammate(folder.name)}
              aria-label={`New teammate in ${folder.name}`}
              title={`New teammate in ${folder.name}`}
              className="grid size-6 place-items-center rounded-md opacity-0 hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 group-hover/folder:opacity-100"
            >
              <Icon name="Plus" className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setMenu((value) => !value)}
              aria-label={`${folder.name} options`}
              className={cn(
                "grid size-6 place-items-center rounded-md hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 group-hover/folder:opacity-100",
                menu ? "opacity-100" : "opacity-0",
              )}
            >
              <Icon name="MoreHorizontal" className="size-3.5" />
            </button>
            {menu ? (
              <div className="absolute right-0 top-full z-30 mt-1 w-52 rounded-xl border border-border/80 bg-popover p-1 text-[13px] text-popover-foreground shadow-lg">
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-accent"
                  onClick={() => {
                    setMenu(false);
                    setRenaming(true);
                  }}
                >
                  <Icon
                    name="Edit"
                    className="size-3.5 text-muted-foreground"
                  />
                  Rename
                </button>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-accent"
                  onClick={() => {
                    setMenu(false);
                    actions.openInstructions(folder);
                  }}
                >
                  <Icon
                    name="FileText"
                    className="size-3.5 text-muted-foreground"
                  />
                  <span className="flex-1">Shared instructions</span>
                  {folder.instructions ? (
                    <span className="size-1.5 rounded-full bg-primary" />
                  ) : null}
                </button>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-destructive hover:bg-destructive/10"
                  onClick={() => {
                    if (!confirming) {
                      setConfirming(true);
                      return;
                    }
                    setMenu(false);
                    setConfirming(false);
                    actions.remove(folder.name);
                  }}
                >
                  <Icon name="Trash2" className="size-3.5" />
                  {confirming
                    ? members.length > 0
                      ? `Delete? ${members.length} move out`
                      : "Click again to delete"
                    : "Delete folder"}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {error ? (
        <div className="px-2 pb-1 text-[11px] text-destructive">{error}</div>
      ) : null}
      {collapsed ? null : members.length > 0 ? (
        <div className="flex flex-col gap-0.5">{children}</div>
      ) : (
        <div className="mx-2 mb-1 rounded-md border border-dashed border-border/70 px-2 py-1.5 text-[11px] text-muted-foreground">
          {actions ? "Drag teammates here, or add one with +" : "Empty"}
        </div>
      )}
    </div>
  );
}

export function ChatList({
  snapshot,
  activeChannel,
  compact = false,
  onOpen,
  actions,
  onNewChannel,
}: {
  snapshot: RoomSnapshot;
  activeChannel: string | null;
  compact?: boolean;
  onOpen: (channel: string) => void;
  actions?: FolderActions;
  onNewChannel?: () => void;
}) {
  const { members, latest, folders, channels } = snapshot;
  const size = compact ? 26 : 34;
  const [collapsed, toggle] = useCollapsed();
  const dragged = dragging.use();
  const isDragging = dragged?.kind === "agent";
  const [overTop, setOverTop] = useState(false);
  /** Where a dragged teammate would land: before or after this row. */
  const [mark, setMark] = useState<{ id: string; after: boolean } | null>(null);
  useEffect(() => {
    if (!dragged) setMark(null);
  }, [dragged]);

  const channelRows = channels.map((channel) => {
    const inside = members.filter((member) =>
      channel.members.includes(member.id),
    );
    const last = latest[channel.id];
    return (
      <Row
        key={channel.id}
        active={activeChannel === channel.id}
        compact={compact}
        avatar={
          <span className="relative shrink-0">
            <RoomAvatar members={inside} size={size} />
            <Badge count={unreadIn(snapshot, channel.id)} />
          </span>
        }
        title={`#${channel.name}`}
        subtitle={inside.map((member) => member.name).join(", ")}
        asking={askLine(snapshot, channel.id)}
        later={laterIn(snapshot, channel.id)}
        live={inside.some((member) => member.busy)}
        line={last ? preview(last, members, true) : compact ? "" : "No messages yet"}
        time={last ? timeLabel(last.createdAt) : ""}
        onOpen={() => onOpen(channel.id)}
      />
    );
  });

  const row = (
    member: Member,
    group: readonly Member[],
    folder: string | null,
  ) => {
    const channel = dmChannel(member.id);
    const last = latest[channel];
    const waiting = member.queued > 0 ? ` · ${member.queued} waiting` : "";
    const here = mark?.id === member.id ? mark : null;
    return (
      <div
        key={member.id}
        className="relative"
        onDragOver={(event) => {
          const current = dragging.get();
          if (!actions || current?.kind !== "agent" || current.id === member.id)
            return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "move";
          const rect = event.currentTarget.getBoundingClientRect();
          const after = event.clientY > rect.top + rect.height / 2;
          if (here?.after !== after) setMark({ id: member.id, after });
        }}
        onDragLeave={() => {
          if (mark?.id === member.id) setMark(null);
        }}
        onDrop={(event) => {
          const current = dragging.get();
          setMark(null);
          if (!actions || current?.kind !== "agent" || current.id === member.id)
            return;
          event.preventDefault();
          event.stopPropagation();
          dragging.set(null);
          const others = group.filter((other) => other.id !== current.id);
          const at = others.findIndex((other) => other.id === member.id);
          actions.move(
            current.id,
            folder,
            Math.max(0, at) + (here?.after ? 1 : 0),
          );
        }}
      >
        {here ? (
          <span
            className={cn(
              "pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-primary",
              here.after ? "-bottom-px" : "-top-px",
            )}
          />
        ) : null}
        <Row
          key={member.id}
          active={activeChannel === channel}
          compact={compact}
          dragId={actions ? member.id : undefined}
          avatar={
            <span className="relative shrink-0">
              <Avatar
                member={member}
                size={size}
                busy={member.busy || member.working > 0}
              />
              <Badge count={unreadIn(snapshot, channel)} />
            </span>
          }
          title={member.name}
          subtitle={member.role}
          asking={askLine(snapshot, channel)}
          later={laterIn(snapshot, channel)}
          live={member.busy || member.working > 0}
          quiet={
            member.notify === "off" || member.notify === "needs"
              ? member.notify
              : null
          }
          line={
            member.busy || member.queued > 0
              ? `${member.busy ? "Responding…" : "Up next"}${waiting}`
              : member.working > 0
                ? `Working on ${member.working} thread${member.working === 1 ? "" : "s"}`
                : last
                  ? preview(last, members, false)
                  : compact
                    ? member.role
                    : ""
          }
          time={last ? timeLabel(last.createdAt) : ""}
          onOpen={() => onOpen(channel)}
        />
      </div>
    );
  };

  const known = new Set(folders.map((folder) => folder.name));
  const loose = members.filter(
    (member) => !member.folder || !known.has(member.folder),
  );
  const draggedFromFolder = isDragging && actions;

  return (
    <div className="flex flex-col gap-0.5">
      <ShimmerStyle />
      {compact ? channelRows : null}
      {draggedFromFolder ? (
        <div
          className={cn(
            "mx-1 rounded-md border border-dashed px-2 py-1 text-center text-[11px] text-muted-foreground transition-colors",
            overTop
              ? "border-primary/60 bg-sidebar-accent text-foreground"
              : "border-border/70",
          )}
          {...dropProps(actions, null, setOverTop)}
        >
          Drop here to take out of a folder
        </div>
      ) : null}
      {loose.map((member) => row(member, loose, null))}
      {folders.map((folder) => {
        const inside = members.filter(
          (member) => member.folder === folder.name,
        );
        return (
          <FolderSection
            key={folder.name}
            folder={folder}
            members={inside}
            collapsed={collapsed.has(folder.name)}
            onToggle={() => toggle(folder.name)}
            actions={actions}
            busy={inside.some((member) => member.busy)}
            onFolderDrop={(name, after) => {
              const others = folders.filter((other) => other.name !== name);
              const at = others.findIndex(
                (other) => other.name === folder.name,
              );
              actions?.orderFolder(name, Math.max(0, at) + (after ? 1 : 0));
            }}
          >
            {inside.map((member) => row(member, inside, folder.name))}
          </FolderSection>
        );
      })}
      {compact ? null : (
        <>
          {channelRows.length > 0 ? (
            <>
              <SectionLabel onAdd={onNewChannel} addLabel="New channel">
                Channels
              </SectionLabel>
              {channelRows}
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

export function SectionLabel({
  children,
  onAdd,
  addLabel,
}: {
  children: React.ReactNode;
  onAdd?: () => void;
  addLabel?: string;
}) {
  return (
    <div className="mt-3 flex h-7 items-center gap-1 px-2 text-xs text-muted-foreground">
      <span className="flex-1">{children}</span>
      {onAdd ? (
        <button
          type="button"
          onClick={onAdd}
          aria-label={addLabel}
          title={addLabel}
          className="grid size-6 place-items-center rounded-md hover:bg-sidebar-accent hover:text-foreground"
        >
          <Icon name="Plus" className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

/** The big avatars along the top of the Team sidebar: one tap opens a chat. */
export function AvatarStrip({
  members,
  onOpen,
}: {
  members: readonly Member[];
  onOpen: (channel: string) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? members : members.slice(0, 8);
  return (
    <div className="grid grid-cols-4 gap-1 px-1">
      {shown.map((member) => (
        <button
          key={member.id}
          type="button"
          onClick={() => onOpen(dmChannel(member.id))}
          className="flex min-w-0 flex-col items-center gap-1 rounded-lg px-1 py-2 hover:bg-sidebar-accent"
        >
          <Avatar
            member={member}
            size={40}
            busy={member.busy || member.working > 0}
          />
          <span className="w-full truncate text-center text-xs font-medium">
            {member.name}
          </span>
          <span className="w-full truncate text-center text-[10px] text-muted-foreground">
            {member.role}
          </span>
        </button>
      ))}
      {members.length > 8 && !all ? (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="text-xs text-muted-foreground"
        >
          +{members.length - 8}
        </button>
      ) : null}
    </div>
  );
}
