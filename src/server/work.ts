// Each teammate's work list: the bb threads they're running (one per job, with
// the project, who asked and which chat to report to) and their to-dos per
// project. Kept by the plugin, so a teammate never has to remember it.
import { randomBytes } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

/**
 * running: the thread is working · waiting: it needs the user (an approval) ·
 * review: its turn ended, the teammate hasn't closed it · blocked: the
 * teammate says it's stuck · done · failed
 */
export type WorkStatus =
  "running" | "waiting" | "review" | "blocked" | "done" | "failed";

export interface WorkItem {
  id: string;
  agentId: string;
  projectId: string;
  projectName: string;
  title: string;
  threadId: string | null;
  /** The chat it was asked in; results are reported there. */
  channel: string;
  requestedBy: string;
  status: WorkStatus;
  /** The last result or the reason it's blocked, short. */
  note: string;
  createdAt: number;
  updatedAt: number;
}

export interface Todo {
  id: string;
  agentId: string;
  projectId: string;
  projectName: string;
  text: string;
  /** Another teammate it's for, or null for the owner. */
  forAgent: string | null;
  done: boolean;
  createdAt: number;
  doneAt: number | null;
}

/** Appended to the room store's migrations: one append-only list per database. */
export const WORK_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS work (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    project_name TEXT NOT NULL,
    title TEXT NOT NULL,
    thread_id TEXT,
    channel TEXT NOT NULL,
    requested_by TEXT NOT NULL,
    status TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS work_agent ON work (agent_id, status)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS work_thread ON work (thread_id) WHERE thread_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS todos (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    project_name TEXT NOT NULL,
    text TEXT NOT NULL,
    for_agent TEXT,
    done INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    done_at INTEGER
  )`,
];

interface WorkRow {
  id: string;
  agent_id: string;
  project_id: string;
  project_name: string;
  title: string;
  thread_id: string | null;
  channel: string;
  requested_by: string;
  status: WorkStatus;
  note: string;
  created_at: number;
  updated_at: number;
}

interface TodoRow {
  id: string;
  agent_id: string;
  project_id: string;
  project_name: string;
  text: string;
  for_agent: string | null;
  done: number;
  created_at: number;
  done_at: number | null;
}

const toWork = (row: WorkRow): WorkItem => ({
  id: row.id,
  agentId: row.agent_id,
  projectId: row.project_id,
  projectName: row.project_name,
  title: row.title,
  threadId: row.thread_id,
  channel: row.channel,
  requestedBy: row.requested_by,
  status: row.status,
  note: row.note,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toTodo = (row: TodoRow): Todo => ({
  id: row.id,
  agentId: row.agent_id,
  projectId: row.project_id,
  projectName: row.project_name,
  text: row.text,
  forAgent: row.for_agent,
  done: row.done === 1,
  createdAt: row.created_at,
  doneAt: row.done_at,
});

/** Short ids an agent can type: w-3f9a, t-81c2. */
const shortId = (prefix: string) =>
  `${prefix}-${randomBytes(2).toString("hex")}`;

/** Work that has ended: it can be cleared from the card. */
export const FINISHED: readonly WorkStatus[] = ["review", "done", "failed"];

/** Finished work stays in lists for this long, then only `--all` shows it. */
export const RECENT_DONE_MS = 6 * 60 * 60_000;

export class WorkStore {
  private readonly db: Database;

  /** Shares the room store's database, which runs WORK_MIGRATIONS. */
  constructor(db: Database) {
    this.db = db;
  }

  addWork(
    item: Omit<WorkItem, "id" | "createdAt" | "updatedAt" | "note"> & {
      note?: string;
    },
  ): WorkItem {
    const now = Date.now();
    let id = shortId("w");
    while (this.work(id)) id = shortId("w");
    this.db
      .prepare(
        `INSERT INTO work (id, agent_id, project_id, project_name, title, thread_id, channel, requested_by, status, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        item.agentId,
        item.projectId,
        item.projectName,
        item.title,
        item.threadId,
        item.channel,
        item.requestedBy,
        item.status,
        item.note ?? "",
        now,
        now,
      );
    return this.work(id)!;
  }

  work(id: string): WorkItem | undefined {
    const row = this.db.prepare(`SELECT * FROM work WHERE id = ?`).get(id) as
      WorkRow | undefined;
    return row ? toWork(row) : undefined;
  }

  workForThread(threadId: string): WorkItem | undefined {
    const row = this.db
      .prepare(`SELECT * FROM work WHERE thread_id = ?`)
      .get(threadId) as WorkRow | undefined;
    return row ? toWork(row) : undefined;
  }

  /** What the user said that led to it, for whoever takes it over. */
  words(id: string): string {
    const row = this.db.prepare(`SELECT words FROM work WHERE id = ?`).get(id) as
      { words: string } | undefined;
    return row?.words ?? "";
  }

  setWords(id: string, words: string): void {
    this.db.prepare(`UPDATE work SET words = ? WHERE id = ?`).run(words, id);
  }

  /** Gives a work item to another teammate (the thread itself is re-parented by the caller). */
  reassign(id: string, agentId: string): WorkItem | undefined {
    this.db
      .prepare(`UPDATE work SET agent_id = ?, updated_at = ? WHERE id = ?`)
      .run(agentId, Date.now(), id);
    return this.work(id);
  }

  update(
    id: string,
    patch: { status?: WorkStatus; note?: string; threadId?: string },
  ): WorkItem | undefined {
    const current = this.work(id);
    if (!current) return undefined;
    this.db
      .prepare(
        `UPDATE work SET status = ?, note = ?, thread_id = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.status ?? current.status,
        (patch.note ?? current.note).slice(0, 600),
        patch.threadId ?? current.threadId,
        Date.now(),
        id,
      );
    return this.work(id);
  }

  /** Open work, plus work finished in the last few hours; one teammate's or everyone's. */
  listWork(
    agentId: string | null,
    options: { all?: boolean; projectId?: string } = {},
  ): WorkItem[] {
    const since = options.all ? 0 : Date.now() - RECENT_DONE_MS;
    const rows = this.db
      .prepare(
        `SELECT * FROM work
         WHERE (? IS NULL OR agent_id = ?) AND (? IS NULL OR project_id = ?)
           AND (status NOT IN ('done', 'failed') OR updated_at >= ?)
           AND (? = 1 OR dismissed = 0)
         ORDER BY project_name, created_at DESC`,
      )
      .all(
        agentId,
        agentId,
        options.projectId ?? null,
        options.projectId ?? null,
        since,
        options.all ? 1 : 0,
      ) as WorkRow[];
    return rows.map(toWork);
  }

  /**
   * Hides finished work from the card (it stays in `bb teammates work --all`). A
   * finished turn nobody closed yet counts as done. Returns what was hidden.
   */
  dismissWork(ids: readonly string[]): WorkItem[] {
    const hidden: WorkItem[] = [];
    for (const id of ids) {
      const item = this.work(id);
      // A running job has to be stopped first; anything else (finished,
      // stuck, waiting) can be cleared, and a cleared open job is closed.
      if (!item || item.status === "running") continue;
      const open = !FINISHED.includes(item.status);
      this.db
        .prepare(
          `UPDATE work SET dismissed = 1, status = CASE status WHEN 'failed' THEN 'failed' ELSE 'done' END, note = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          open
            ? `Cleared by the user${item.note ? `: ${item.note}` : "."}`.slice(0, 600)
            : item.note,
          Date.now(),
          id,
        );
      hidden.push(item);
    }
    return hidden;
  }

  /** Clears to-dos from the card; an open one is closed with it. */
  dismissTodos(ids: readonly string[]): number {
    let count = 0;
    for (const id of ids)
      count += this.db
        .prepare(
          `UPDATE todos SET dismissed = 1, done = 1, done_at = COALESCE(done_at, ?) WHERE id = ?`,
        )
        .run(Date.now(), id).changes;
    return count;
  }

  addTodo(todo: Omit<Todo, "id" | "createdAt" | "done" | "doneAt">): Todo {
    let id = shortId("t");
    while (this.todo(id)) id = shortId("t");
    this.db
      .prepare(
        `INSERT INTO todos (id, agent_id, project_id, project_name, text, for_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        todo.agentId,
        todo.projectId,
        todo.projectName,
        todo.text.slice(0, 500),
        todo.forAgent,
        Date.now(),
      );
    return this.todo(id)!;
  }

  todo(id: string): Todo | undefined {
    const row = this.db.prepare(`SELECT * FROM todos WHERE id = ?`).get(id) as
      TodoRow | undefined;
    return row ? toTodo(row) : undefined;
  }

  setTodo(id: string, done: boolean): Todo | undefined {
    this.db
      .prepare(`UPDATE todos SET done = ?, done_at = ? WHERE id = ?`)
      .run(done ? 1 : 0, done ? Date.now() : null, id);
    return this.todo(id);
  }

  /** Open to-dos (and ones ticked in the last few hours) owned by, or for, a teammate; or everyone's. */
  listTodos(
    agentId: string | null,
    options: { all?: boolean; projectId?: string } = {},
  ): Todo[] {
    const since = options.all ? 0 : Date.now() - RECENT_DONE_MS;
    const rows = this.db
      .prepare(
        `SELECT * FROM todos
         WHERE (? IS NULL OR agent_id = ? OR for_agent = ?) AND (? IS NULL OR project_id = ?)
           AND (done = 0 OR done_at >= ?)
           AND (? = 1 OR dismissed = 0)
         ORDER BY project_name, done, created_at`,
      )
      .all(
        agentId,
        agentId,
        agentId,
        options.projectId ?? null,
        options.projectId ?? null,
        since,
        options.all ? 1 : 0,
      ) as TodoRow[];
    return rows.map(toTodo);
  }
}
