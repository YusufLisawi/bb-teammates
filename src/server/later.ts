// Messages the user put off to handle later. At the time they picked, the
// teammate whose chat it is reminds them there and on their devices, and again
// every half hour or hour until they mark it done or pick another time. The
// reminders are the plugin's own messages in the teammate's name: no model
// runs, so they come on time even while the teammate is busy.
//
// Only a message's newest reminder stays in the chat, so one that waits all day
// is one bubble, not ten.
import { basename } from "node:path";
import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import type { Later } from "../contract.js";
import { snippet } from "../snippet.js";
import type { RoomStore, StoredMessage } from "./store.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

const MINUTE = 60_000;
const DAY = 86_400_000;
/** How often due reminders are looked for. */
const TICK_MS = 10_000;
/** Repeats due this soon in the same chat go along, as one notification. */
const TOGETHER_MS = 10 * MINUTE;
/** A notification that didn't go out (that plugin is reloading) gets another try. */
const RETRY_MS = 30_000;
/** Finished ones stay listed this long, to undo and so their reminder says "Done". */
const KEEP_DONE_MS = 7 * DAY;
const GIST_MAX = 220;

/** Appended to the room store's migrations (one append-only list). */
export const LATER_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS later (
    id TEXT PRIMARY KEY,
    message_id INTEGER NOT NULL UNIQUE,
    channel TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    gist TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    due_at INTEGER NOT NULL,
    every_ms INTEGER NOT NULL,
    reminded INTEGER NOT NULL DEFAULT 0,
    reminded_at INTEGER,
    reminder_id INTEGER,
    done_at INTEGER,
    utc_offset INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS later_due ON later (done_at, due_at)`,
  // On a reminder: which put-off message it's about.
  `ALTER TABLE messages ADD COLUMN later_id TEXT`,
];

interface LaterRow {
  id: string;
  message_id: number;
  channel: string;
  agent_id: string;
  gist: string;
  created_at: number;
  /** The next reminder. */
  due_at: number;
  /** Then again this often. */
  every_ms: number;
  /** Reminders sent since the time was last picked. */
  reminded: number;
  reminded_at: number | null;
  /** The newest reminder's message. */
  reminder_id: number | null;
  done_at: number | null;
  /** The user's clock, in minutes ahead of UTC; null for this machine's. */
  utc_offset: number | null;
}

/** Who reminds, and in which chat. */
export interface Place {
  channel: string;
  agentId: string;
}

export interface LaterDeps {
  store: RoomStore;
  /** For a chat and the message's author; null when there's no one on the team. */
  place(channel: string, author: string): Place | null;
  /** "22:00-08:00" on the user's clock; blank for none. */
  quietHours(): string;
  /** Tells the user's devices, whatever chat is open. */
  notify(place: Place, gists: readonly string[]): Promise<void>;
  publish(): void;
  log(message: string): void;
  now?(): number;
}

const refusal = (code: "invalid" | "not_found", message: string) =>
  new experimental_PluginRpcRefusal({ code, message });

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const short = text.slice(0, max - 1);
  const space = short.lastIndexOf(" ");
  return `${(space > max * 0.6 ? short.slice(0, space) : short).trimEnd()}…`;
}

/** What a put-off message is about, in a line or two. */
export function gistOf(message: Pick<StoredMessage, "text" | "attachments">): string {
  const text = snippet(message.text);
  if (text) return cut(text, GIST_MAX);
  // Only a file or a small ui block: the file's name says it best.
  const file =
    /\b(?:File|Image)\(\s*"([^"]+)"/u.exec(message.text)?.[1] ??
    message.attachments[0]?.name;
  return file ? basename(file) : "The message you saved";
}

/** A time as the user's clock shows it, to read with the UTC getters. */
export const onClock = (at: number, utcOffset: number | null): Date =>
  new Date(at + (utcOffset ?? -new Date(at).getTimezoneOffset()) * MINUTE);

/** When quiet hours ("22:00-08:00") end, if `at` falls in them; else null. */
export function quietUntil(
  at: number,
  hours: string,
  utcOffset: number | null = null,
): number | null {
  const match =
    /^\s*(\d{1,2})(?::(\d{2}))?\s*(?:-|–|to)\s*(\d{1,2})(?::(\d{2}))?\s*$/iu.exec(
      hours,
    );
  if (!match) return null;
  const from = Number(match[1]) * 60 + Number(match[2] ?? 0);
  const to = Number(match[3]) * 60 + Number(match[4] ?? 0);
  if (from === to || from > 1_440 || to > 1_440) return null;
  const clock = onClock(at, utcOffset);
  const minute = clock.getUTCHours() * 60 + clock.getUTCMinutes();
  const inside =
    from < to
      ? minute >= from && minute < to
      : minute >= from || minute < to;
  if (!inside) return null;
  const left = (to - minute + 1_440) % 1_440;
  return at - (at % MINUTE) + left * MINUTE;
}

/** Put off for half an hour, it comes back every half hour; for longer, every hour. */
const everyFor = (delay: number) => (delay <= 45 * MINUTE ? 30 : 60) * MINUTE;

function view(row: LaterRow): Later {
  return {
    id: row.id,
    messageId: row.message_id,
    channel: row.channel,
    agentId: row.agent_id,
    text: row.gist,
    createdAt: row.created_at,
    dueAt: row.due_at,
    everyMinutes: Math.round(row.every_ms / MINUTE),
    reminded: row.reminded,
    remindedAt: row.reminded_at,
    reminderId: row.reminder_id,
    doneAt: row.done_at,
    utcOffset: row.utc_offset,
  };
}

export function setupLater(deps: LaterDeps) {
  const { store } = deps;
  const db: Database = store.db;
  const now = deps.now ?? Date.now;
  let timer: ReturnType<typeof setInterval> | null = null;
  const retries = new Set<ReturnType<typeof setTimeout>>();

  const byId = (id: string) =>
    db.prepare(`SELECT * FROM later WHERE id = ?`).get(id) as
      | LaterRow
      | undefined;

  function need(id: string): LaterRow {
    const row = byId(id);
    if (!row) throw refusal("not_found", "That isn't on your list anymore.");
    return row;
  }

  /** The reminder after one at `at`: a repeat, so it waits out quiet hours. */
  function nextAfter(row: LaterRow, at: number): number {
    const next = at + row.every_ms;
    return quietUntil(next, deps.quietHours(), row.utc_offset) ?? next;
  }

  /** Puts a message off until `at`, or moves one that already is. */
  function set(input: {
    messageId: number;
    at: number;
    utcOffset?: number;
  }): Later {
    const at = now();
    const found = store.message(input.messageId);
    // Putting a reminder off means the message it's about.
    const messageId = found?.laterId
      ? need(found.laterId).message_id
      : input.messageId;
    const message = store.message(messageId);
    if (!message) throw refusal("not_found", "That message is gone.");
    if (message.author === "you" || message.author === "system")
      throw refusal("invalid", "Only teammates' messages can be saved for later.");
    if (input.at > at + 366 * DAY)
      throw refusal("invalid", "Pick a time within a year.");
    if (input.at < at - 5 * MINUTE)
      throw refusal("invalid", "That time has already passed.");
    const place = deps.place(message.channel, message.author);
    if (!place) throw refusal("invalid", "There's no teammate to remind you.");
    const due = Math.max(input.at, at + MINUTE);
    const row = db
      .prepare(
        `INSERT INTO later (id, message_id, channel, agent_id, gist, created_at, due_at, every_ms, utc_offset)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(message_id) DO UPDATE SET
           channel = excluded.channel, agent_id = excluded.agent_id,
           due_at = excluded.due_at, every_ms = excluded.every_ms,
           utc_offset = COALESCE(excluded.utc_offset, utc_offset),
           created_at = CASE WHEN done_at IS NULL THEN created_at ELSE excluded.created_at END,
           reminded = 0, done_at = NULL
         RETURNING *`,
      )
      .get(
        `l-${messageId.toString(36)}`,
        messageId,
        place.channel,
        place.agentId,
        gistOf(message),
        at,
        due,
        everyFor(due - at),
        input.utcOffset ?? null,
      ) as LaterRow;
    deps.publish();
    return view(row);
  }

  /** Handled, or not after all. */
  function finish(input: { id: string; done: boolean }): Later {
    const row = need(input.id);
    const at = now();
    if (input.done) {
      if (row.done_at === null)
        db.prepare(`UPDATE later SET done_at = ? WHERE id = ?`).run(at, row.id);
    } else if (row.done_at !== null) {
      // Back on the list: its next reminder stands, unless that has passed.
      db.prepare(`UPDATE later SET done_at = NULL, due_at = ? WHERE id = ?`).run(
        row.due_at > at ? row.due_at : nextAfter(row, at),
        row.id,
      );
    }
    deps.publish();
    return view(need(row.id));
  }

  /** One reminder, claimed first: while a reload hands over, two plugins look for them. */
  const remind = db.transaction(
    (row: LaterRow, place: Place, at: number): StoredMessage | null => {
      const claimed = db
        .prepare(
          `UPDATE later SET due_at = ?, reminded = reminded + 1, reminded_at = ?, channel = ?, agent_id = ?
           WHERE id = ? AND due_at = ? AND done_at IS NULL`,
        )
        .run(
          nextAfter(row, at),
          at,
          place.channel,
          place.agentId,
          row.id,
          row.due_at,
        );
      if (claimed.changes !== 1) return null;
      if (row.reminder_id !== null) store.remove(row.reminder_id);
      const message = store.add({
        channel: place.channel,
        author: place.agentId,
        text: `${row.reminded === 0 ? "Reminder" : "Still on your list"}: ${row.gist}`,
        replyTo: row.message_id,
        laterId: row.id,
      });
      db.prepare(`UPDATE later SET reminder_id = ? WHERE id = ?`).run(
        message.id,
        row.id,
      );
      return message;
    },
  );

  function notify(place: Place, gists: readonly string[], again = true): void {
    deps.notify(place, gists).catch((error: unknown) => {
      if (!again || timer === null) {
        deps.log(`reminder notification failed: ${String(error)}`);
        return;
      }
      const retry = setTimeout(() => {
        retries.delete(retry);
        notify(place, gists, false);
      }, RETRY_MS);
      retries.add(retry);
    });
  }

  function tick(): void {
    const at = now();
    const rows = db
      .prepare(
        `SELECT * FROM later WHERE done_at IS NULL AND (due_at <= ? OR (reminded > 0 AND due_at <= ?))
         ORDER BY due_at, message_id`,
      )
      .all(at, at + TOGETHER_MS) as LaterRow[];
    if (!rows.some((row) => row.due_at <= at)) return;
    const chats = new Map<string, { place: Place; rows: LaterRow[] }>();
    let changed = false;
    for (const row of rows) {
      const quiet =
        row.reminded > 0
          ? quietUntil(at, deps.quietHours(), row.utc_offset)
          : null;
      if (quiet !== null) {
        // Repeats wait for the morning; the time you picked never does.
        if (row.due_at <= at) {
          db.prepare(
            `UPDATE later SET due_at = ? WHERE id = ? AND due_at = ?`,
          ).run(quiet, row.id, row.due_at);
          changed = true;
        }
        continue;
      }
      const place = deps.place(row.channel, row.agent_id);
      if (!place) continue;
      const chat = chats.get(place.channel);
      if (chat) chat.rows.push(row);
      else chats.set(place.channel, { place, rows: [row] });
    }
    for (const { place, rows: here } of chats.values()) {
      if (!here.some((row) => row.due_at <= at)) continue;
      const sent = here.filter((row) => remind(row, place, at) !== null);
      if (sent.length === 0) continue;
      changed = true;
      notify(
        place,
        sent.map((row) => row.gist),
      );
    }
    if (changed) deps.publish();
  }

  function list(): Later[] {
    return (
      db
        .prepare(
          `SELECT * FROM later WHERE done_at IS NULL OR done_at > ? ORDER BY due_at, message_id`,
        )
        .all(now() - KEEP_DONE_MS) as LaterRow[]
    ).map(view);
  }

  return {
    set,
    finish,
    tick,
    /** Open ones and those finished lately, by their next reminder. */
    list,
    /** What's still to handle, in one chat or in all. */
    open: (channel?: string): Later[] =>
      list().filter(
        (item) =>
          item.doneAt === null &&
          (channel === undefined || item.channel === channel),
      ),
    get: (id: string): Later | undefined => {
      const row = byId(id);
      return row && view(row);
    },
    /** The message was dealt with some other way (its question got an answer). */
    handled(messageId: number): void {
      const row = db
        .prepare(`SELECT id FROM later WHERE message_id = ? AND done_at IS NULL`)
        .get(messageId) as { id: string } | undefined;
      if (row) finish({ id: row.id, done: true });
    },
    start(): void {
      timer ??= setInterval(() => {
        try {
          tick();
        } catch (error) {
          deps.log(`reminders: ${String(error)}`);
        }
      }, TICK_MS);
    },
    dispose(): void {
      if (timer !== null) clearInterval(timer);
      timer = null;
      for (const retry of retries) clearTimeout(retry);
    },
  };
}
