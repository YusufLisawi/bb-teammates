// The list in bb's sidebar while the Teammates page is open: a row per teammate (their direct chat) and the
// channels you made. It reads the shared room store and calls actions that
// TeamBridge, mounted app-wide, set.
import { useEffect, useState } from "react";
import { useBbNavigate, type ExperimentalBadge } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { CallHost } from "./CallHost.js";
import { ChannelDialog } from "./ChannelDialog.js";
import { ChatList, type FolderActions } from "./ChatList.js";
import {
  subPathFor,
  teamAction,
  unreadIn,
  useRoom,
  useRoomSnapshot,
} from "./data.js";
import { LaterIcon } from "./glyphs.js";
import { NewTeammateDialog } from "./NewTeammate.js";
import { openFileFromAnywhere, setUi, useUi } from "./uiState.js";

let openChat: (channel: string) => void = () => undefined;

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

const ICON_BUTTON =
  "grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground pointer-coarse:size-10";

export function TeamList() {
  const snapshot = useRoomSnapshot();
  const { channel } = useUi();
  const navigate = useBbNavigate();
  const [creatingFolder, setCreatingFolder] = useState(false);
  const add = (kind: "teammate" | "channel") =>
    setUi({ adding: true, addKind: kind, addTo: null });

  return (
    <div className="px-2 pb-6 pt-1">
      <div className="mb-1 flex h-8 items-center px-2">
        <span className="flex-1 text-sm font-medium">Your team</span>
        <button
          type="button"
          onClick={() => setCreatingFolder(true)}
          aria-label="New folder"
          title="New folder"
          className={ICON_BUTTON}
        >
          <Icon name="FolderPlus" className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => add("teammate")}
          aria-label="New teammate or channel"
          title="New teammate or channel"
          className={ICON_BUTTON}
        >
          <Icon name="Plus" className="size-4" />
        </button>
      </div>
      {creatingFolder ? (
        <NewFolderRow onDone={() => setCreatingFolder(false)} />
      ) : null}
      <RemindersRow onOpen={() => navigate.toPluginPanel("reminders")} />
      <ChatList
        snapshot={snapshot}
        activeChannel={channel}
        actions={folderActions}
        onNewChannel={() => add("channel")}
        onOpen={(chat) =>
          navigate.toPluginPanel("room", { subPath: subPathFor(chat) })
        }
      />
      <button
        type="button"
        onClick={() => add("teammate")}
        className="mt-1 flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground pointer-coarse:h-11"
      >
        <Icon name="UserRoundPlus" className="size-4 shrink-0" />
        New teammate
      </button>
    </div>
  );
}

/** How many messages wait for you, on the page's entry in bb's navigation. */
export function useUnreadBadge(): ExperimentalBadge | null {
  const snapshot = useRoomSnapshot();
  const count = [
    ...snapshot.members.map((member) => `dm:${member.id}`),
    ...snapshot.channels.map((channel) => channel.id),
  ].reduce((sum, channel) => sum + unreadIn(snapshot, channel), 0);
  return count > 0 ? { count, label: `${count} unread` } : null;
}

/** Mounted app-wide: keeps the room in sync and wires navigation for the list. */
export function TeamBridge() {
  const { agentsDir, hostId, folders } = useRoom();
  const { adding, addKind, addTo, editingChannel } = useUi();
  const navigate = useBbNavigate();
  useEffect(() => {
    openChat = (channel) =>
      navigate.toPluginPanel("room", { subPath: subPathFor(channel) });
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
