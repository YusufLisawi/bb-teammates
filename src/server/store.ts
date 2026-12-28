// The room's messages and each teammate's thread, in the plugin's SQLite.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { RoomMessage } from "../contract.js";
import { DELEGATION_MIGRATIONS } from "./delegations.js";
import { LATER_MIGRATIONS } from "./later.js";
import { MEMORY_MIGRATIONS } from "./memory.js";
import { WORK_MIGRATIONS } from "./work.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

interface MessageRow {
  id: number;
  created_at: number;
  author: string;
  text: string;
  thread_id: string | null;
  hop: number;
  channel: string;
  attachments: string | null;
  reply_to: number | null;
  later_id: string | null;
  choices: string | null;
  aside: number;
}

interface AgentRow {
  id: string;
  thread_id: string | null;
  last_seen_id: number;
}

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at INTEGER NOT NULL,
    author TEXT NOT NULL,
    text TEXT NOT NULL,
    thread_id TEXT,
    hop INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    thread_id TEXT,
    last_seen_id INTEGER NOT NULL DEFAULT 0
  )`,
  // "room", or "dm:<teammate id>" for a direct chat.
  `ALTER TABLE messages ADD COLUMN channel TEXT NOT NULL DEFAULT 'room'`,
  `CREATE INDEX IF NOT EXISTS messages_channel ON messages (channel, id)`,
  ...WORK_MIGRATIONS,
  `ALTER TABLE messages ADD COLUMN attachments TEXT`,
  `ALTER TABLE messages ADD COLUMN reply_to INTEGER`,
  // Finished work and to-dos you cleared from the work card.
  `ALTER TABLE work ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE todos ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0`,
  // Long memory: full-text search over every message, and optional vectors.
  ...MEMORY_MIGRATIONS,
  // How far the user has read each chat, so every device agrees on what's new.
  `CREATE TABLE IF NOT EXISTS reads (
    channel TEXT PRIMARY KEY,
    last_id INTEGER NOT NULL DEFAULT 0
  )`,
  // What teammates' threads are waiting on the user for (src/server/asks.ts).
  `CREATE TABLE IF NOT EXISTS asks (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    message_id INTEGER,
    work TEXT,
    provider TEXT,
    created_at INTEGER NOT NULL,
    interaction TEXT NOT NULL
  )`,
  // Messages you put off, with their reminders, and the asks between teammates.
  ...LATER_MIGRATIONS,
  ...DELEGATION_MIGRATIONS,
  // The quick answers a teammate offers with a question, as a JSON list.
  `ALTER TABLE messages ADD COLUMN choices TEXT`,
  // Teammates talking to each other, which the chat folds away. Older ones:
  // what they asked in each other's chats, and the notes about it.
  `ALTER TABLE messages ADD COLUMN aside INTEGER NOT NULL DEFAULT 0`,
  `UPDATE messages SET aside = 1 WHERE later_id IS NULL AND (
    (author NOT IN ('you', 'system') AND channel LIKE 'dm:%'
      AND author != substr(channel, 4) AND text LIKE '@%')
    OR (author = 'system' AND text LIKE '% asked % in %''s chat.'))`,
  // What you said that led to a job, for the agent that does it.
  `ALTER TABLE work ADD COLUMN words TEXT NOT NULL DEFAULT ''`,
];

export interface StoredMessage extends RoomMessage {
  /** How many teammate-to-teammate handoffs led here; the user resets it. */
  hop: number;
}

type Attachment = RoomMessage["attachments"][number];

function parseAttachments(raw: string | null): Attachment[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Attachment[]) : [];
  } catch {
    return [];
  }
}

function parseChoices(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function toMessage(row: MessageRow): StoredMessage {
  return {
    id: row.id,
    createdAt: row.created_at,
    author: row.author,
    text: row.text,
    threadId: row.thread_id,
    channel: row.channel,
    attachments: parseAttachments(row.attachments),
    replyTo: row.reply_to,
    laterId: row.later_id,
    choices: parseChoices(row.choices),
    aside: row.aside === 1,
    hop: row.hop,
  };
}

export class RoomStore {
  readonly db: Database;

  constructor(bb: BbPluginApi) {
    this.db = bb.storage.database();
    bb.storage.migrate(this.db, MIGRATIONS);
  }

  add(message: {
    channel: string;
    author: string;
    text: string;
    threadId?: string | null;
    hop?: number;
    attachments?: Attachment[];
    replyTo?: number | null;
    laterId?: string | null;
    choices?: readonly string[];
    aside?: boolean;
  }): StoredMessage {
    const row = this.db
      .prepare(
        `INSERT INTO messages (created_at, author, text, thread_id, hop, channel, attachments, reply_to, later_id, choices, aside)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        Date.now(),
        message.author,
        message.text,
        message.threadId ?? null,
        message.hop ?? 0,
        message.channel,
        message.attachments?.length
          ? JSON.stringify(message.attachments)
          : null,
        message.replyTo ?? null,
        message.laterId ?? null,
        message.choices?.length ? JSON.stringify(message.choices) : null,
        message.aside ? 1 : 0,
      ) as MessageRow;
    return toMessage(row);
  }

  /** Takes a message out for good: only a reminder that a newer one replaces. */
  remove(id: number): void {
    this.db.prepare(`DELETE FROM messages WHERE id = ?`).run(id);
  }

  message(id: number): StoredMessage | undefined {
    const row = this.db
      .prepare(`SELECT * FROM messages WHERE id = ?`)
      .get(id) as MessageRow | undefined;
    return row ? toMessage(row) : undefined;
  }

  /** What you wrote in reply to a message, oldest first. */
  answersTo(id: number): StoredMessage[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM messages WHERE reply_to = ? AND author = 'you' ORDER BY id`,
        )
        .all(id) as MessageRow[]
    ).map(toMessage);
  }

  /** The newest messages, of one channel or of all; `hasMore` when older ones exist. */
  page(
    channel: string | null,
    beforeId: number | null,
    limit: number,
  ): { messages: StoredMessage[]; hasMore: boolean } {
    const rows = this.db
      .prepare(
        `SELECT * FROM messages WHERE (? IS NULL OR channel = ?) AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?`,
      )
      .all(channel, channel, beforeId, beforeId, limit + 1) as MessageRow[];
    const hasMore = rows.length > limit;
    return { messages: rows.slice(0, limit).reverse().map(toMessage), hasMore };
  }

  since(afterId: number, limit = 200): StoredMessage[] {
    return (
      this.db
        .prepare(`SELECT * FROM messages WHERE id > ? ORDER BY id ASC LIMIT ?`)
        .all(afterId, limit) as MessageRow[]
    ).map(toMessage);
  }

  /** The last message with text in each channel, to or from you (not system lines, nor teammates among themselves). */
  lastPerChannel(): StoredMessage[] {
    return (
      this.db
        .prepare(
          `SELECT m.* FROM messages m
           JOIN (SELECT channel, MAX(id) AS id FROM messages WHERE text != '' AND author != 'system' AND aside = 0 GROUP BY channel) last ON last.id = m.id`,
        )
        .all() as MessageRow[]
    ).map(toMessage);
  }

  /** What teammates told the user lately, oldest first. */
  toldSince(at: number, limit: number): StoredMessage[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM messages WHERE created_at > ? AND aside = 0 AND later_id IS NULL
           AND text != '' AND author NOT IN ('you', 'system') ORDER BY id DESC LIMIT ?`,
        )
        .all(at, limit) as MessageRow[]
    )
      .reverse()
      .map(toMessage);
  }

  /** The user's last message in a chat; empty before the first. */
  lastFromYou(channel: string): string {
    const row = this.db
      .prepare(
        `SELECT text FROM messages WHERE channel = ? AND author = 'you' ORDER BY id DESC LIMIT 1`,
      )
      .get(channel) as { text: string } | undefined;
    return row?.text ?? "";
  }

  /** The user has written in this chat at least once. */
  userSpokeIn(channel: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM messages WHERE channel = ? AND author = 'you' LIMIT 1`,
        )
        .get(channel) !== undefined
    );
  }

  hasThreadCard(threadId: string): boolean {
    return (
      this.db
        .prepare(`SELECT 1 FROM messages WHERE thread_id = ? LIMIT 1`)
        .get(threadId) !== undefined
    );
  }

  agent(id: string): AgentRow {
    const row = this.db.prepare(`SELECT * FROM agents WHERE id = ?`).get(id) as
      AgentRow | undefined;
    return row ?? { id, thread_id: null, last_seen_id: 0 };
  }

  agents(): AgentRow[] {
    return this.db.prepare(`SELECT * FROM agents`).all() as AgentRow[];
  }

  setAgentThread(id: string, threadId: string | null): void {
    this.db
      .prepare(
        `INSERT INTO agents (id, thread_id) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET thread_id = excluded.thread_id`,
      )
      .run(id, threadId);
  }

  /** How far the user has read each chat. */
  reads(): Record<string, number> {
    const rows = this.db
      .prepare(`SELECT channel, last_id FROM reads`)
      .all() as Array<{ channel: string; last_id: number }>;
    return Object.fromEntries(rows.map((row) => [row.channel, row.last_id]));
  }

  /** Moves a chat's read mark forward, never back; `moved` when it did. */
  markRead(
    channel: string,
    lastId: number,
  ): { lastId: number; moved: boolean } {
    const row = this.db
      .prepare(`SELECT last_id FROM reads WHERE channel = ?`)
      .get(channel) as { last_id: number } | undefined;
    const before = row?.last_id ?? 0;
    if (lastId <= before) return { lastId: before, moved: false };
    this.db
      .prepare(
        `INSERT INTO reads (channel, last_id) VALUES (?, ?)
         ON CONFLICT(channel) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)`,
      )
      .run(channel, lastId);
    return { lastId, moved: true };
  }

  setLastSeen(id: string, messageId: number): void {
    this.db
      .prepare(
        `INSERT INTO agents (id, last_seen_id) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET last_seen_id = MAX(last_seen_id, excluded.last_seen_id)`,
      )
      .run(id, messageId);
  }
}
