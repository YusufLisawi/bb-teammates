// The asks between teammates, one row each. They used to be a single value in
// the plugin's key-value store, which holds 256 KB; a busy week outgrew that
// and nothing was saved anymore.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

/** Appended to the room store's migrations (one append-only list). */
export const DELEGATION_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS delegations (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL
  )`,
];

/** Closed asks are kept this long, for `bb teammates chain --all`. */
const KEEP_MS = 7 * 86_400_000;

interface Kept {
  id: string;
  open: boolean;
  createdAt: number;
}

const worthKeeping = (item: Kept) =>
  item.open || Date.now() - item.createdAt < KEEP_MS;

export class DelegationStore<T extends Kept> {
  /** Each row as last written, so a save only touches what changed. */
  private saved = new Map<string, string>();

  constructor(private readonly db: Database) {}

  /** Takes over a list saved the old way; rows already here win. */
  adopt(items: readonly T[]): void {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO delegations (id, data) VALUES (?, ?)`,
    );
    this.db.transaction(() => {
      for (const item of items)
        if (worthKeeping(item)) insert.run(item.id, JSON.stringify(item));
    })();
  }

  load(): T[] {
    const rows = this.db
      .prepare(`SELECT id, data FROM delegations`)
      .all() as Array<{ id: string; data: string }>;
    this.saved = new Map(rows.map((row) => [row.id, row.data]));
    return rows
      .map((row) => JSON.parse(row.data) as T)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  save(items: Iterable<T>): void {
    const next = new Map<string, string>();
    for (const item of items)
      if (worthKeeping(item)) next.set(item.id, JSON.stringify(item));
    const write = this.db.prepare(
      `INSERT OR REPLACE INTO delegations (id, data) VALUES (?, ?)`,
    );
    const remove = this.db.prepare(`DELETE FROM delegations WHERE id = ?`);
    this.db.transaction(() => {
      for (const [id, data] of next)
        if (this.saved.get(id) !== data) write.run(id, data);
      for (const id of this.saved.keys()) if (!next.has(id)) remove.run(id);
    })();
    this.saved = next;
  }
}
