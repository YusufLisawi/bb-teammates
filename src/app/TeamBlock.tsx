// The team at the top of the sidebar (src/sidebar): a row per teammate (their
// direct chat) and the channels you made. It reads the shared room store and
// calls actions that TeamBridge, mounted app-wide, set. With another sidebar,
// ChatSwitcher puts the same chats above the page instead.
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { Avatar } from "./bits.js";
import { CallHost } from "./CallHost.js";
import { ChannelDialog } from "./ChannelDialog.js";
import { ChatList, type FolderActions } from "./ChatList.js";
import {
  dmChannel,
  subPathFor,
  teamAction,
  unreadIn,
  useRoom,
  useRoomSnapshot,
} from "./data.js";
import { LaterIcon } from "./glyphs.js";
import { NewTeammateDialog } from "./NewTeammate.js";
import { openFileFromAnywhere, setUi, useUi } from "./uiState.js";
import { sidebarSeen } from "../sidebar/seen.js";

let openChat: (channel: string) => void = () => undefined;
let openReminders: () => void = () => undefined;

const folderActions: FolderActions = {
  move: (agentId, folder, index) =>
    void teamAction((rpc) =>
      rpc.call("agent_move", {
        agentId,
        folder,
        ...(index === undefined ? {} : { index }),
      }),
    ).catch((error: unknown) =>
      window.alert(error instanceof Error ? error.message : String(error)),
    ),
  orderFolder: (name, index) =>
    void teamAction((rpc) => rpc.call("folder_order", { name, index })).catch(
      () => undefined,
    ),
  rename: async (from, to) => {
    await teamAction((rpc) => rpc.call("folder_rename", { from, to }));
  },
  remove: (name) =>
    void teamAction((rpc) => rpc.call("folder_delete", { name })).catch(
      () => undefined,
    ),
  openInstructions: (folder) => {
    // Shown from the Team page; open the room first if no chat is on screen.
    if (!openFileFromAnywhere(folder.file)) openChat("");
  },
  addTeammate: (folder) =>
    setUi({ adding: true, addKind: "teammate", addTo: folder }),
};

function NewFolderRow({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const create = async () => {
    const value = name.trim();
    if (!value) {
      onDone();
      return;
    }
    setSaving(true);
    try {
      await teamAction((rpc) => rpc.call("folder_create", { name: value }));
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="mx-1 mb-1 flex flex-col gap-1 rounded-lg bg-sidebar-accent/60 p-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <div className="flex items-center gap-1.5">
        <Icon
          name="FolderPlus"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
        <input
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onDone();
          }}
          placeholder="Folder name, like Marketing"
          maxLength={60}
          disabled={saving}
          className="h-7 min-w-0 flex-1 rounded-md bg-background px-2 text-xs outline-none ring-1 ring-border placeholder:text-muted-foreground"
        />
      </div>
      {error ? (
        <span className="px-1 text-[11px] text-destructive">{error}</span>
      ) : null}
    </form>
  );
}

/** Above the teammates: all reminders, amber while one waits for you. */
function RemindersRow({ onOpen }: { onOpen: () => void }) {
  const { later } = useRoomSnapshot();
  const { reminders } = useUi();
  const saved = later.filter((item) => item.doneAt === null);
  const waiting = saved.filter((item) => item.reminded > 0).length;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={reminders ? "page" : undefined}
      className={cn(
        "mb-0.5 flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] transition-colors hover:bg-sidebar-accent pointer-coarse:h-11",
        reminders && "bg-sidebar-accent",
      )}
    >
      <LaterIcon
        className={cn(
          "size-4 shrink-0",
          waiting > 0
            ? "text-amber-600 dark:text-amber-500"
            : "text-muted-foreground",
        )}
      />
      <span className="flex-1 truncate">Reminders</span>
      {saved.length > 0 ? (
        <span
          className={cn(
            "shrink-0 text-xs tabular-nums",
            waiting > 0
              ? "font-medium text-amber-600 dark:text-amber-400"
              : "text-muted-foreground",
          )}
        >
          {waiting > 0 ? `${waiting} waiting` : saved.length}
        </span>
      ) : null}
    </button>
  );
}

const OPEN_KEY = "teammates:sidebar-open:v1";

export function TeamBlock({ onNavigate }: { onNavigate: () => void }) {
  const snapshot = useRoomSnapshot();
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(OPEN_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const toggle = () => {
    setOpen((value) => {
      try {
        window.localStorage.setItem(OPEN_KEY, value ? "0" : "1");
      } catch {
        // Only the remembered state is lost.
      }
      return !value;
    });
  };
  const busy = snapshot.members.some(
    (member) => member.busy || member.working > 0,
  );
  const unread = [
    ...snapshot.members.map((member) => dmChannel(member.id)),
    ...snapshot.channels.map((group) => group.id),
  ].reduce((sum, id) => sum + unreadIn(snapshot, id), 0);
  const { channel } = useUi();
  const [creatingFolder, setCreatingFolder] = useState(false);

  return (
    <div className="mb-2">
      <div className="group flex h-7 items-center px-2">
        <button
          type="button"
          onClick={toggle}
          className="flex flex-1 items-center gap-1 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground"
        >
          <Icon
            name={open ? "ChevronDown" : "ChevronRight"}
            className="size-3"
          />
          Team
          {!open && busy ? (
            <span className="ml-1 size-1.5 animate-pulse rounded-full bg-blue-500" />
          ) : null}
          {!open && unread > 0 ? (
            <span
              aria-label={`${unread} unread`}
              className="ml-1 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] font-semibold tabular-nums leading-none text-primary-foreground"
            >
              {unread}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => {
            setCreatingFolder(true);
            if (!open) toggle();
          }}
          aria-label="New folder"
          title="New folder"
          className="grid size-6 place-items-center rounded-md text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:size-9 pointer-coarse:opacity-100"
        >
          <Icon name="FolderPlus" className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() =>
            setUi({ adding: true, addKind: "teammate", addTo: null })
          }
          aria-label="New teammate or channel"
          title="New teammate or channel"
          className="grid size-6 place-items-center rounded-md text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:size-9 pointer-coarse:opacity-100"
        >
          <Icon name="Plus" className="size-3.5" />
        </button>
      </div>
      {open && creatingFolder ? (
        <NewFolderRow onDone={() => setCreatingFolder(false)} />
      ) : null}
      {open ? (
        <RemindersRow
          onOpen={() => {
            openReminders();
            onNavigate();
          }}
        />
      ) : null}
      {open ? (
        <ChatList
          snapshot={snapshot}
          activeChannel={channel}
          actions={folderActions}
          onNewChannel={() =>
            setUi({ adding: true, addKind: "channel", addTo: null })
          }
          onOpen={(channel) => {
            openChat(channel);
            onNavigate();
          }}
        />
      ) : null}
      {open && snapshot.members.length > 0 && snapshot.members.length <= 3 ? (
        <button
          type="button"
          onClick={() =>
            setUi({ adding: true, addKind: "teammate", addTo: null })
          }
          className="mt-0.5 flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground pointer-coarse:h-11"
        >
          <Icon name="UserRoundPlus" className="size-4 shrink-0" />
          New teammate
        </button>
      ) : null}
    </div>
  );
}

/** The chats in a row above the page, for when bb shows another sidebar. */
function ChatSwitcher() {
  const snapshot = useRoomSnapshot();
  const seen = useSyncExternalStore(sidebarSeen.subscribe, sidebarSeen.get);
  const { channel } = useUi();
  const chip = (active: boolean) =>
    cn(
      "flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors hover:bg-accent pointer-coarse:h-11",
      active ? "border-border bg-accent font-medium" : "border-transparent",
    );
  const unread = (id: string) =>
    unreadIn(snapshot, id) > 0 ? (
      <span className="size-1.5 rounded-full bg-primary" aria-label="Unread" />
    ) : null;
  const ours =
    snapshot.sidebar === "ours" || (snapshot.sidebar === "automatic" && seen);
  if (!snapshot.loaded || ours) return null;
  return (
    <nav
      aria-label="Chats"
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-3 py-1.5"
    >
      {snapshot.members.map((member) => {
        const id = dmChannel(member.id);
        return (
          <button
            key={id}
            type="button"
            title={member.role}
            onClick={() => openChat(id)}
            className={chip(channel === id)}
          >
            <Avatar
              member={member}
              size={20}
              busy={member.busy || member.working > 0}
            />
            {member.name}
            {unread(id)}
          </button>
        );
      })}
      {snapshot.channels.map((group) => (
        <button
          key={group.id}
          type="button"
          onClick={() => openChat(group.id)}
          className={chip(channel === group.id)}
        >
          #{group.name}
          {unread(group.id)}
        </button>
      ))}
      <button
        type="button"
        onClick={() => openReminders()}
        aria-label="Reminders"
        title="Reminders"
        className={chip(false)}
      >
        <LaterIcon className="size-4 text-muted-foreground" />
      </button>
      <button
        type="button"
        onClick={() =>
          setUi({ adding: true, addKind: "teammate", addTo: null })
        }
        aria-label="New teammate or channel"
        title="New teammate or channel"
        className={chip(false)}
      >
        <Icon name="Plus" className="size-4 text-muted-foreground" />
      </button>
    </nav>
  );
}

/** Mounted app-wide: keeps the room in sync and wires navigation for the list. */
export function TeamBridge() {
  const { agentsDir, hostId, folders } = useRoom();
  const { adding, addKind, addTo, editingChannel } = useUi();
  const navigate = useBbNavigate();
  useEffect(() => {
    openChat = (channel) =>
      navigate.toPluginPanel("room", { subPath: subPathFor(channel) });
    openReminders = () => navigate.toPluginPanel("reminders");
  }, [navigate]);
  // "New teammate" from the list opens here;
  // the live call runs here too, so it outlives the chat page.
  return (
    <>
      <CallHost onOpenChat={(channel) => openChat(channel)} />
      <ChannelDialog
        editing={editingChannel}
        onClose={() => setUi({ editingChannel: null })}
        onSaved={(id) => openChat(id)}
      />
      <NewTeammateDialog
        open={adding}
        kind={addKind}
        onKindChange={(kind) => setUi({ addKind: kind })}
        onOpenChange={(value) => setUi({ adding: value })}
        onChannelCreated={(id) => openChat(id)}
        agentsDir={agentsDir}
        folders={folders.map((folder) => folder.name)}
        initialFolder={addTo}
        onCreated={(_file, id) => openChat(`dm:${id}`)}
      />
    </>
  );
}

/** A page of this plugin, with the chats above it when the sidebar lacks them. */
export function WithChats({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <ChatSwitcher />
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
