// One copy of the team's chats for the whole app: the Team page, its sidebar
// and the list in the sidebar all read it. It loads the latest messages
// once, takes new ones and team changes from the "room-changed" signal, and
// catches up whenever it may have missed signals (see "Staying current").
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  experimental_useSidebarThreads,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type PluginSidebarThread,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import type {
  AgentFolder,
  Ask,
  Later,
  Member,
  RoomMessage,
  TeamChannel,
  rpcContract,
} from "../contract.js";
import { ROOM_CHANGED, ROOM_READ } from "../signals.js";
import { snippet } from "../snippet.js";

type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;
type TeamState = StandardSchemaV1InferOutput<
  (typeof rpcContract)["team_state"]["output"]
>;

export const ROOM = "room";
export const dmChannel = (id: string) => `dm:${id}`;

export interface RoomSnapshot {
  /** Every loaded message, oldest first, across chats. */
  messages: RoomMessage[];
  /** Chats with older messages still on the server. */
  hasMore: Record<string, boolean>;
  loaded: boolean;
  members: Member[];
  /** The latest message with text in each chat. */
  latest: Record<string, RoomMessage>;
  /** The last message id the user saw in each chat, on any device. */
  read: Record<string, number>;
  /** Group folders teammates are organized in (companies, departments). */
  folders: AgentFolder[];
  /** Group chats you made for a few teammates. */
  channels: TeamChannel[];
  /** Questions and approvals teammates' threads are waiting on you for. */
  asks: Ask[];
  /** Messages you saved for later, by their next reminder, and those done this week. */
  later: Later[];
  /** What a teammate without their own provider and model runs on. */
  defaults: { provider: string | null; model: string | null; reasoning: string | null };
  /** Which sidebar the user picked in bb. */
  sidebar: "ours" | "automatic" | "other";
  agentsDir: string;
  hostId: string | null;
  projectId: string | null;
  error: string | null;
}

const FIRST_PAGE = 200;
const PAGE = 60;
const CACHE_KEY = "teammates:state:v2";
const READ_KEY = "teammates:read:v1";
/** Failed pulls in a row before the page says it can't reach bb. */
const QUIET_FAILURES = 3;

function cached<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Only the instant first paint is lost.
  }
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const room = (() => {
  const cache = cached<{
    members?: Member[];
    folders?: AgentFolder[];
    channels?: TeamChannel[];
    latest?: Record<string, RoomMessage>;
  }>(CACHE_KEY, {});
  let snapshot: RoomSnapshot = {
    messages: [],
    hasMore: {},
    loaded: false,
    members: Array.isArray(cache.members) ? cache.members : [],
    folders: Array.isArray(cache.folders) ? cache.folders : [],
    channels: Array.isArray(cache.channels) ? cache.channels : [],
    asks: [],
    later: [],
    defaults: { provider: null, model: null, reasoning: null },
    sidebar: "automatic",
    latest: cache.latest ?? {},
    read: cached<Record<string, number>>(READ_KEY, {}),
    agentsDir: "",
    hostId: null,
    projectId: null,
    error: null,
  };
  const listeners = new Set<() => void>();
  let rpc: Rpc | null = null;
  let pulling = false;
  let again = false;
  let queued = false;
  /** The team state last drawn, so an unchanged answer doesn't redraw the app. */
  let drawn = "";
  /** When the server last answered a pull. */
  let heardAt = 0;
  let failures = 0;
  let retry: number | null = null;

  function set(next: Partial<RoomSnapshot>): void {
    snapshot = { ...snapshot, ...next };
    if (next.members || next.latest || next.folders || next.channels)
      save(CACHE_KEY, {
        members: snapshot.members,
        folders: snapshot.folders,
        channels: snapshot.channels,
        latest: snapshot.latest,
      });
    if (next.read) save(READ_KEY, snapshot.read);
    for (const listener of listeners) listener();
  }

  function merge(incoming: RoomMessage[]): RoomMessage[] {
    if (incoming.length === 0) return snapshot.messages;
    const byId = new Map(
      snapshot.messages.map((message) => [message.id, message]),
    );
    for (const message of incoming) byId.set(message.id, message);
    // A reminder takes the place of the last one about the same message.
    const reminders = new Map<string, number>();
    for (const { id, laterId } of byId.values()) {
      if (!laterId) continue;
      const other = reminders.get(laterId);
      if (other !== undefined) byId.delete(Math.min(id, other));
      reminders.set(laterId, Math.max(id, other ?? 0));
    }
    return [...byId.values()].sort((a, b) => a.id - b.id);
  }

  /**
   * What you just did with saved messages, shown at once. Each stands until a
   * pull that started after the server took it: an older one doesn't know yet.
   */
  const acted = new Map<number, { item: Later; pull: number | null }>();
  let pulls = 0;
  /** One at a time, so two quick taps reach the server in order. */
  let acting: Promise<unknown> = Promise.resolve();

  const byDue = (a: Later, b: Later) =>
    a.dueAt - b.dueAt || a.messageId - b.messageId;

  function withActed(server: Later[], pull: number): Later[] {
    for (const [messageId, act] of acted)
      if (act.pull !== null && act.pull < pull) acted.delete(messageId);
    if (acted.size === 0) return server;
    return [
      ...server.filter((item) => !acted.has(item.messageId)),
      ...[...acted.values()].map((act) => act.item),
    ].sort(byDue);
  }

  /** Shows a change to a saved message right away, and takes it back if the server refuses. */
  async function actLater(
    next: Later,
    work: (rpc: Rpc) => Promise<Later>,
  ): Promise<void> {
    const client = rpc;
    if (!client) throw new Error("The team is still loading.");
    const { messageId } = next;
    const before = snapshot.later.find((item) => item.messageId === messageId);
    const show = (item: Later | undefined) =>
      set({
        later: [
          ...snapshot.later.filter((other) => other.messageId !== messageId),
          ...(item ? [item] : []),
        ].sort(byDue),
      });
    const act: { item: Later; pull: number | null } = { item: next, pull: null };
    acted.set(messageId, act);
    show(next);
    const run = acting.then(() => work(client));
    acting = run.catch(() => undefined);
    try {
      const item = await run;
      if (acted.get(messageId) !== act) return;
      acted.set(messageId, { item, pull: pulls });
      show(item);
      void pull();
    } catch (error) {
      if (acted.get(messageId) === act) {
        acted.delete(messageId);
        show(before);
        void pull();
      }
      throw error;
    }
  }

  /** Read marks the server didn't take (bb out of reach): sent again after the next pull. */
  const unsent = new Map<string, number>();
  function sendRead(channel: string, lastId: number): void {
    unsent.delete(channel);
    const keep = () => {
      if ((unsent.get(channel) ?? 0) < lastId) unsent.set(channel, lastId);
    };
    if (!rpc) return keep();
    rpc.call("room_read", { channel, lastId }).catch(keep);
  }

  /** The server's read marks move this device's forward, never back. */
  function mergeRead(server: Record<string, number>): Record<string, number> | null {
    let read: Record<string, number> | null = null;
    for (const [channel, id] of Object.entries(server))
      if (id > (snapshot.read[channel] ?? -1))
        (read ??= { ...snapshot.read })[channel] = id;
    return read;
  }

  /** What a pull brought: new messages (or a fresh first page) and the team. */
  function apply(
    state: TeamState,
    messages: RoomMessage[],
    page: { hasMore: boolean } | null,
    started: number,
  ): void {
    const next: Partial<RoomSnapshot> = {};
    if (page) {
      // A chat with nothing in the first page may still have history.
      const inPage = new Set(messages.map((message) => message.channel));
      const hasMore: Record<string, boolean> = {};
      for (const member of state.members)
        hasMore[dmChannel(member.id)] =
          page.hasMore || !inPage.has(dmChannel(member.id));
      for (const channel of state.channels)
        hasMore[channel.id] = page.hasMore || !inPage.has(channel.id);
      Object.assign(next, { messages, hasMore, loaded: true });
    } else if (messages.length > 0) next.messages = merge(messages);
    const team = {
      members: state.members,
      folders: state.folders,
      channels: state.channels,
      // An older server (mid-reload) has none to give.
      asks: state.asks ?? [],
      later: withActed(state.later ?? [], started),
      defaults: state.defaults,
      sidebar: state.sidebar ?? "automatic",
      latest: Object.fromEntries(
        state.latest.map((message) => [message.channel, message]),
      ),
      agentsDir: state.agentsDir,
      hostId: state.hostId,
      projectId: state.projectId,
    };
    const key = JSON.stringify(team);
    if (key !== drawn) {
      drawn = key;
      Object.assign(next, team);
    }
    const read = mergeRead(state.read);
    if (read) next.read = read;
    if (snapshot.error) next.error = null;
    if (Object.keys(next).length > 0) set(next);
  }

  /**
   * Brings the store up to date: the latest page on the first pull, then
   * only what's new. Away so long that more than a page arrived, it starts
   * over from the latest page rather than leave a gap in a chat.
   */
  async function pull(): Promise<void> {
    if (!rpc) return;
    if (pulling) {
      again = true;
      return;
    }
    pulling = true;
    try {
      do {
        again = false;
        const started = ++pulls;
        if (snapshot.loaded) {
          const afterId = snapshot.messages.at(-1)?.id ?? 0;
          const [since, state] = await Promise.all([
            rpc.call("room_since", { afterId }),
            rpc.call("team_state", null),
          ]);
          if (!since.hasMore) {
            apply(state, since.messages, null, started);
            continue;
          }
        }
        const [page, state] = await Promise.all([
          rpc.call("room_list", {
            channel: null,
            beforeId: null,
            limit: FIRST_PAGE,
          }),
          rpc.call("team_state", null),
        ]);
        apply(state, page.messages, page, started);
      } while (again);
      heardAt = Date.now();
      failures = 0;
      for (const [channel, lastId] of [...unsent]) sendRead(channel, lastId);
    } catch (error) {
      failures += 1;
      // A blip while waking or switching networks retries quietly.
      if (!snapshot.loaded || failures >= QUIET_FAILURES)
        set({
          error: snapshot.loaded
            ? `Can't reach bb (${messageOf(error)}). Trying again…`
            : messageOf(error),
        });
      if (retry === null) {
        retry = window.setTimeout(
          () => {
            retry = null;
            void pull();
          },
          Math.min(30_000, 1_000 * 2 ** (failures - 1)),
        );
      }
    } finally {
      pulling = false;
    }
  }

  /** Loads the page before what's here; false when there's nothing more, or it failed. */
  async function older(channel: string, limit = PAGE): Promise<boolean> {
    if (!rpc || !snapshot.hasMore[channel]) return false;
    const first = snapshot.messages.find(
      (message) => message.channel === channel,
    );
    try {
      const page = await rpc.call("room_list", {
        channel,
        beforeId: first?.id ?? null,
        limit,
      });
      set({
        messages: merge(page.messages),
        hasMore: { ...snapshot.hasMore, [channel]: page.hasMore },
      });
      return page.messages.length > 0;
    } catch (error) {
      set({ error: messageOf(error) });
      return false;
    }
  }

  return {
    attach(next: Rpc): void {
      const first = rpc === null;
      rpc = next;
      if (first) {
        void pull();
        watch();
      }
    },
    pull,
    /** For signals: several hooks hear the same one; one pull answers them. */
    signal(): void {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        void pull();
      });
    },
    /** The once-a-minute check of a quiet visible page; not while a retry waits. */
    poll(every: number): void {
      if (heardAt > 0 && retry === null && Date.now() - heardAt > every)
        void pull();
    },
    rpc: () => rpc,
    actLater,
    older,
    /** Loads older pages of a chat until it has this message; false when it isn't in there. */
    async reach(channel: string, messageId: number): Promise<boolean> {
      const oldest = () =>
        snapshot.messages.find((message) => message.channel === channel)?.id ??
        Number.MAX_SAFE_INTEGER;
      const there = () =>
        snapshot.messages.some(
          (message) => message.id === messageId && message.channel === channel,
        );
      while (!there() && oldest() > messageId && snapshot.hasMore[channel]) {
        // Nothing came (bb out of reach): don't ask forever.
        if (!(await older(channel))) break;
      }
      return there();
    },
    add(message: RoomMessage): void {
      set({
        messages: merge([message]),
        latest: { ...snapshot.latest, [message.channel]: message },
      });
    },
    markRead(channel: string): void {
      const last = Math.max(
        snapshot.latest[channel]?.id ?? 0,
        newestFor(snapshot.messages, channel),
      );
      if ((snapshot.read[channel] ?? 0) >= last) return;
      set({ read: { ...snapshot.read, [channel]: last } });
      sendRead(channel, last);
    },
    /** Another device read a chat. */
    readElsewhere(channel: string, lastId: number): void {
      if ((snapshot.read[channel] ?? -1) >= lastId) return;
      set({ read: { ...snapshot.read, [channel]: lastId } });
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => snapshot,
  };
})();

// ---- Staying current ---------------------------------------------------------
// bb's realtime signals only reach a page while its connection is up. A phone
// app in the background, a laptop asleep or a dropped network miss them, and
// nothing would catch up until the next message. So the store also catches up
// when the connection comes back, when the page is shown again, when the
// device wakes or comes back online, and checks once a minute while the page
// is visible. Panels that load their own data follow with useCatchUp().

/** A quiet visible page checks this often, in case signals stopped arriving. */
const POLL_MS = 60_000;
const TICK_MS = 5_000;
/** A 5 s timer this late means the page was frozen: the device slept or the app was in the background. */
const SLEPT_MS = 20_000;
/** Focus alone (switching windows) catches up at most this often. */
const FOCUS_EVERY_MS = 30_000;

const catchUpListeners = new Set<() => void>();
let catchUpTimer: number | null = null;

/** Something may have been missed: pull what changed and tell the panels. */
function catchUp(): void {
  if (catchUpTimer !== null) return;
  // Waking fires several of these together; one catch-up answers them all.
  catchUpTimer = window.setTimeout(() => {
    catchUpTimer = null;
    void room.pull();
    for (const listener of catchUpListeners) listener();
  }, 250);
}

let watching = false;
function watch(): void {
  if (watching) return;
  watching = true;
  const visible = () => document.visibilityState !== "hidden";
  document.addEventListener("visibilitychange", () => visible() && catchUp());
  // Page Lifecycle: a frozen tab (Chrome, Android) was resumed.
  document.addEventListener("resume", catchUp);
  window.addEventListener("pageshow", (event) => event.persisted && catchUp());
  window.addEventListener("online", catchUp);
  let focusedAt = 0;
  window.addEventListener("focus", () => {
    if (Date.now() - focusedAt < FOCUS_EVERY_MS) return;
    focusedAt = Date.now();
    catchUp();
  });
  let tick = Date.now();
  window.setInterval(() => {
    const now = Date.now();
    const slept = now - tick > SLEPT_MS;
    tick = now;
    if (!visible()) return;
    if (slept) catchUp();
    else room.poll(POLL_MS);
  }, TICK_MS);
}

/**
 * Calls `listener` whenever the app catches up after it may have missed
 * changes (back from the background, reconnected, woke up), so data loaded
 * outside the room store reloads too. Returns the unsubscribe.
 */
export function onCatchUp(listener: () => void): () => void {
  catchUpListeners.add(listener);
  return () => {
    catchUpListeners.delete(listener);
  };
}

/** onCatchUp for a component: a panel that loads its own data reloads it. */
export function useCatchUp(onCaughtUp: () => void): void {
  const latest = useRef(onCaughtUp);
  latest.current = onCaughtUp;
  useEffect(() => onCatchUp(() => latest.current()), []);
}

/** bb's realtime connection came back: whatever it carried meanwhile was lost. */
function useCatchUpOnReconnect(): void {
  const state = useRealtimeConnectionState();
  const previous = useRef(state);
  useEffect(() => {
    const was = previous.current;
    previous.current = state;
    if (state === "connected" && was !== "connected") catchUp();
  }, [state]);
}

/**
 * Runs a team action from anywhere, where
 * this plugin's hooks aren't at hand; the room store holds the RPC client.
 */
export async function teamAction<T>(work: (rpc: Rpc) => Promise<T>): Promise<T> {
  const rpc = room.rpc();
  if (!rpc) throw new Error("The team is still loading.");
  const result = await work(rpc);
  void room.pull();
  return result;
}

const HALF_HOUR = 30 * 60_000;

/**
 * Saves a teammate's message for later, or moves its reminder. It shows at
 * once; rejects (and takes it back) when the server refuses.
 */
export function saveForLater(messageId: number, at: number): Promise<void> {
  const { later, messages } = room.get();
  const item = later.find((candidate) => candidate.messageId === messageId);
  const message = messages.find((candidate) => candidate.id === messageId);
  const channel = item?.channel ?? message?.channel ?? "";
  const now = Date.now();
  const utcOffset = -new Date(at).getTimezoneOffset();
  return room.actLater(
    {
      // The server's own id for it (src/server/later.ts).
      id: `l-${messageId.toString(36)}`,
      messageId,
      channel,
      agentId:
        item?.agentId ??
        (channel.startsWith("dm:")
          ? channel.slice("dm:".length)
          : (message?.author ?? "")),
      text: item?.text ?? snippet(message?.text ?? "").slice(0, 220),
      createdAt: item && item.doneAt === null ? item.createdAt : now,
      dueAt: at,
      everyMinutes: at - now <= 1.5 * HALF_HOUR ? 30 : 60,
      reminded: 0,
      remindedAt: item?.remindedAt ?? null,
      reminderId: item?.reminderId ?? null,
      doneAt: null,
      utcOffset,
    },
    (rpc) => rpc.call("later_set", { messageId, at, utcOffset }),
  );
}

/** Handled: no more reminders. `done: false` puts it back on the list. */
export function finishLater(item: Later, done: boolean): Promise<void> {
  return room.actLater(
    { ...item, doneAt: done ? Date.now() : null },
    (rpc) => rpc.call("later_done", { id: item.id, done }),
  );
}

/** What you still have to handle in a chat: how many, and how many reminded you already. */
export function laterIn(
  snapshot: RoomSnapshot,
  channel: string,
): { saved: number; waiting: number } {
  const here = snapshot.later.filter(
    (item) => item.channel === channel && item.doneAt === null,
  );
  return {
    saved: here.length,
    waiting: here.filter((item) => item.reminded > 0).length,
  };
}

export const reachMessage = room.reach;

export function useTeamRpc(): Rpc {
  return useRpc<typeof rpcContract>();
}

/** Chat data with the plugin's RPC: only inside this plugin's own surfaces. */
export function useRoom() {
  const rpc = useTeamRpc();
  useEffect(() => room.attach(rpc), [rpc]);
  useRealtime(ROOM_CHANGED, room.signal);
  useRealtime(ROOM_READ, (payload) => {
    const { channel, lastId } = (payload ?? {}) as {
      channel?: unknown;
      lastId?: unknown;
    };
    if (typeof channel === "string" && typeof lastId === "number")
      room.readElsewhere(channel, lastId);
  });
  useCatchUpOnReconnect();
  const snapshot = useSyncExternalStore(room.subscribe, room.get);
  return {
    ...snapshot,
    rpc,
    older: room.older,
    add: room.add,
    markRead: room.markRead,
  };
}

/** Chat data without RPC, for components drawn in another plugin's tree. */
export function useRoomSnapshot(): RoomSnapshot {
  return useSyncExternalStore(room.subscribe, room.get);
}

/** A chat's newest loaded message that isn't just between teammates; 0 without one. */
export function newestFor(
  messages: readonly RoomMessage[],
  channel: string,
): number {
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at]!;
    if (message.channel === channel && !message.aside) return message.id;
  }
  return 0;
}

/** Messages from teammates the user hasn't seen yet in a chat. */
export function unreadIn(snapshot: RoomSnapshot, channel: string): number {
  const read = snapshot.read[channel];
  const latest = snapshot.latest[channel];
  if (!latest || latest.author === "you") return 0;
  if (read === undefined) return 0;
  const loaded = snapshot.messages.filter(
    (message) =>
      message.channel === channel &&
      message.id > read &&
      message.author !== "you" &&
      message.text !== "" &&
      !message.aside,
  ).length;
  return loaded || (latest.id > read ? 1 : 0);
}

export function markRead(channel: string): void {
  room.markRead(channel);
}

export function timeLabel(at: number): string {
  const date = new Date(at);
  if (date.toDateString() === new Date().toDateString()) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  if (Date.now() - at < 6 * 86_400_000)
    return date.toLocaleDateString([], { weekday: "short" });
  return date.toLocaleDateString([], { day: "numeric", month: "short" });
}

export type WorkState = "working" | "needs-you" | "failed" | "done" | "idle";

export function workState(thread: PluginSidebarThread | undefined): WorkState {
  if (!thread) return "idle";
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input")
    return "needs-you";
  if (
    thread.status === "error" ||
    thread.indicator === "unread-error" ||
    thread.queuedWork === "failed"
  )
    return "failed";
  if (
    thread.status === "active" ||
    thread.status === "starting" ||
    thread.status === "pending"
  )
    return "working";
  if (
    thread.indicator === "background-agent" ||
    thread.indicator === "background-command" ||
    thread.indicator === "workflow"
  )
    return "working";
  return thread.isUnread ? "done" : "idle";
}

export interface TeamView {
  threads: Map<string, PluginSidebarThread>;
  /** The threads each teammate opened (directly), newest first. */
  work: Map<string, PluginSidebarThread[]>;
}

/** Live bb threads, organised around the team. */
export function useTeamView(members: readonly Member[]): TeamView {
  const { threads: all } = experimental_useSidebarThreads();
  return useMemo(() => {
    const threads = new Map(all.map((thread) => [thread.id, thread]));
    const byThread = new Map<string, string>();
    for (const member of members)
      if (member.threadId) byThread.set(member.threadId, member.id);
    const work = new Map<string, PluginSidebarThread[]>(
      members.map((member) => [member.id, []]),
    );
    for (const thread of all) {
      const owner = thread.parentThreadId
        ? byThread.get(thread.parentThreadId)
        : undefined;
      if (owner && !thread.isArchived) work.get(owner)?.push(thread);
    }
    for (const list of work.values())
      list.sort((a, b) => b.updatedAt - a.updatedAt);
    return { threads, work };
  }, [all, members]);
}

/**
 * "dm/<id>" | "ch/<slug>" sub-paths of the Team page ↔ chats. No sub-path is
 * ROOM: not a chat anymore, just "open the default one".
 */
export function channelFromSubPath(subPath: string): string {
  const [first, second] = subPath
    .split("/")
    .map((part) => decodeURIComponent(part));
  if (first === "dm" && second) return dmChannel(second);
  if (first === "ch" && second) return `ch:${second}`;
  return ROOM;
}

export function subPathFor(channel: string): string {
  if (channel.startsWith("dm:")) return `dm/${channel.slice("dm:".length)}`;
  if (channel.startsWith("ch:")) return `ch/${channel.slice("ch:".length)}`;
  return "";
}

export const isChannel = (channel: string) => channel.startsWith("ch:");
