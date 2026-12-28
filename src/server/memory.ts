// Long memory: every chat message is searchable, so a teammate can recall what
// was said weeks ago, even after a new session (another provider, an edited
// AGENT.md, a restart). Two ways to match, merged:
//
// - Words: SQLite's full-text index (FTS5) over the messages table. Always on,
//   no model, a few KB per hundred messages.
// - Meaning: an optional small embedding per message (256 numbers, about 1 KB),
//   so "the database we picked" finds "Omar would pick PostgreSQL". Needs an
//   embeddings provider (OpenAI by default when its key is set).
//
// Searches are scoped to what a teammate could have seen: the old team room,
// their own direct chat, their channels, and anything they wrote.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

/** Appended to the room store's migrations (one append-only list). */
export const MEMORY_MIGRATIONS = [
  `CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2')`,
  `CREATE TRIGGER IF NOT EXISTS messages_fts_insert AFTER INSERT ON messages BEGIN INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END`,
  `CREATE TRIGGER IF NOT EXISTS messages_fts_delete AFTER DELETE ON messages BEGIN INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text); END`,
  `CREATE TRIGGER IF NOT EXISTS messages_fts_update AFTER UPDATE OF text ON messages BEGIN INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text); INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END`,
  `INSERT INTO messages_fts(messages_fts) VALUES ('rebuild')`,
  `CREATE TABLE IF NOT EXISTS memory_vectors (message_id INTEGER PRIMARY KEY, model TEXT NOT NULL, vector BLOB NOT NULL)`,
];

export interface Recalled {
  id: number;
  createdAt: number;
  channel: string;
  author: string;
  text: string;
}

/** Turns text into vectors; null when no embeddings provider is set up. */
export type Embedder = {
  model: string;
  embed(texts: string[]): Promise<Float32Array[]>;
} | null;

const STOP = new Set(
  "a an and are as at be but by can could did do does for from had has have he her his how i if in into is it its just me my no not of on or our she so than that the their them then there these they this to too us was we were what when where which who why will with would you your yes ok okay hey hi please thanks el la los las de del que y en un una es por con para lo se al".split(
    " ",
  ),
);

/** Free text → an FTS5 query: meaningful words, any of them, prefix-matched. */
export function ftsQuery(text: string): string | null {
  const words = [
    ...new Set(
      (text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter(
        (word) => !STOP.has(word),
      ),
    ),
  ].slice(0, 16);
  if (words.length === 0) return null;
  return words.map((word) => `"${word.replace(/"/gu, "")}"*`).join(" OR ");
}

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export class Memory {
  private vectors = new Map<number, Float32Array>();
  private loadedModel: string | null = null;

  constructor(
    private readonly db: Database,
    private readonly embedder: () => Embedder,
    private readonly log: (message: string) => void,
    /** The channels a teammate is in. */
    private readonly channelsOf: (agentId: string) => string[] = () => [],
  ) {}

  /**
   * Who can see what: the old room, their direct chat, their channels, and their
   * own messages. Reminders only repeat a message that's already in there.
   */
  private scope(agentId: string) {
    const channels = this.channelsOf(agentId);
    return {
      sql: `(m.later_id IS NULL AND (m.channel = 'room' OR m.channel = ? OR m.author = ?${channels.map(() => " OR m.channel = ?").join("")}))`,
      params: [`dm:${agentId}`, agentId, ...channels],
    };
  }

  private byWords(
    agentId: string,
    query: string,
    limit: number,
    beforeId: number | null,
  ): Recalled[] {
    const match = ftsQuery(query);
    if (!match) return [];
    const scope = this.scope(agentId);
    try {
      return this.db
        .prepare(
          `SELECT m.id, m.created_at AS createdAt, m.channel, m.author, m.text
           FROM messages_fts f JOIN messages m ON m.id = f.rowid
           WHERE messages_fts MATCH ? AND ${scope.sql} AND m.author != 'system' AND m.text != ''
             AND (? IS NULL OR m.id < ?)
           ORDER BY bm25(messages_fts) LIMIT ?`,
        )
        .all(match, ...scope.params, beforeId, beforeId, limit) as Recalled[];
    } catch (error) {
      this.log(`recall by words failed: ${String(error)}`);
      return [];
    }
  }

  private loadVectors(model: string): void {
    if (this.loadedModel === model) return;
    this.vectors.clear();
    const rows = this.db
      .prepare(
        `SELECT message_id AS id, vector FROM memory_vectors WHERE model = ?`,
      )
      .all(model) as { id: number; vector: Buffer }[];
    for (const row of rows)
      this.vectors.set(
        row.id,
        new Float32Array(
          row.vector.buffer.slice(
            row.vector.byteOffset,
            row.vector.byteOffset + row.vector.byteLength,
          ),
        ),
      );
    this.loadedModel = model;
  }

  private async byMeaning(
    agentId: string,
    query: string,
    limit: number,
    beforeId: number | null,
  ): Promise<Recalled[]> {
    const embedder = this.embedder();
    if (!embedder) return [];
    try {
      this.loadVectors(embedder.model);
      if (this.vectors.size === 0) return [];
      const [target] = await embedder.embed([query.slice(0, 2_000)]);
      if (!target) return [];
      const scored = [...this.vectors]
        .filter(([id]) => beforeId === null || id < beforeId)
        .map(([id, vector]) => ({ id, score: cosine(target, vector) }))
        .filter((hit) => hit.score > 0.3)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit * 3);
      if (scored.length === 0) return [];
      const scope = this.scope(agentId);
      const rows = this.db
        .prepare(
          `SELECT m.id, m.created_at AS createdAt, m.channel, m.author, m.text FROM messages m
           WHERE m.id IN (${scored.map(() => "?").join(",")}) AND ${scope.sql} AND m.author != 'system'`,
        )
        .all(...scored.map((hit) => hit.id), ...scope.params) as Recalled[];
      const byId = new Map(rows.map((row) => [row.id, row]));
      return scored
        .map((hit) => byId.get(hit.id))
        .filter((row): row is Recalled => row !== undefined)
        .slice(0, limit);
    } catch (error) {
      this.log(`recall by meaning failed: ${String(error)}`);
      return [];
    }
  }

  /** The most relevant earlier messages for `query`, best first. */
  async recall(
    agentId: string,
    query: string,
    options: {
      limit?: number;
      beforeId?: number | null;
      exclude?: ReadonlySet<number>;
    } = {},
  ): Promise<Recalled[]> {
    const limit = options.limit ?? 8;
    const beforeId = options.beforeId ?? null;
    const [words, meaning] = await Promise.all([
      Promise.resolve(this.byWords(agentId, query, limit * 3, beforeId)),
      this.byMeaning(agentId, query, limit * 3, beforeId),
    ]);
    // Reciprocal rank fusion: a message both searches like ranks highest. When
    // meaning is available it leads, since loose word matches are noisier.
    const weights = meaning.length > 0 ? [0.5, 1] : [1, 0];
    const scores = new Map<number, { row: Recalled; score: number }>();
    [words, meaning].forEach((list, which) =>
      list.forEach((row, rank) => {
        const entry = scores.get(row.id) ?? { row, score: 0 };
        entry.score += weights[which]! / (10 + rank);
        scores.set(row.id, entry);
      }),
    );
    return [...scores.values()]
      .filter((entry) => !options.exclude?.has(entry.row.id))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((entry) => entry.row);
  }

  /** Messages around one, for context: a few before and after in the same chat. */
  around(id: number, span = 3): Recalled[] {
    const row = this.db
      .prepare(`SELECT channel FROM messages WHERE id = ?`)
      .get(id) as { channel: string } | undefined;
    if (!row) return [];
    const before = this.db
      .prepare(
        `SELECT id, created_at AS createdAt, channel, author, text FROM messages
         WHERE channel = ? AND id <= ? AND text != '' ORDER BY id DESC LIMIT ?`,
      )
      .all(row.channel, id, span + 1) as Recalled[];
    const after = this.db
      .prepare(
        `SELECT id, created_at AS createdAt, channel, author, text FROM messages
         WHERE channel = ? AND id > ? AND text != '' ORDER BY id LIMIT ?`,
      )
      .all(row.channel, id, span) as Recalled[];
    return [...before.reverse(), ...after];
  }

  /** Embeds messages that don't have a vector yet, a batch at a time. */
  async indexSome(batch = 64): Promise<number> {
    const embedder = this.embedder();
    if (!embedder) return 0;
    const rows = this.db
      .prepare(
        `SELECT m.id, m.text FROM messages m
         LEFT JOIN memory_vectors v ON v.message_id = m.id AND v.model = ?
         WHERE v.message_id IS NULL AND m.text != '' AND m.author != 'system' AND m.later_id IS NULL
         ORDER BY m.id DESC LIMIT ?`,
      )
      .all(embedder.model, batch) as { id: number; text: string }[];
    if (rows.length === 0) return 0;
    const vectors = await embedder.embed(
      rows.map((row) => row.text.slice(0, 2_000)),
    );
    const insert = this.db.prepare(
      `INSERT OR REPLACE INTO memory_vectors (message_id, model, vector) VALUES (?, ?, ?)`,
    );
    rows.forEach((row, index) => {
      const vector = vectors[index];
      if (!vector) return;
      insert.run(row.id, embedder.model, Buffer.from(vector.buffer));
      if (this.loadedModel === embedder.model) this.vectors.set(row.id, vector);
    });
    return rows.length;
  }

  stats(model: string | null): { messages: number; vectors: number } {
    const messages = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM messages WHERE text != '' AND author != 'system' AND later_id IS NULL`,
        )
        .get() as { n: number }
    ).n;
    const vectors = model
      ? (
          this.db
            .prepare(`SELECT COUNT(*) AS n FROM memory_vectors WHERE model = ?`)
            .get(model) as { n: number }
        ).n
      : 0;
    return { messages, vectors };
  }
}

/** OpenAI's small embedding model, cut to 256 numbers per message. */
export function openAiEmbedder(key: string): NonNullable<Embedder> {
  const model = "text-embedding-3-small@256";
  return {
    model,
    async embed(texts) {
      const response = await fetch("https://api.openai.com/v1/embeddings", {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "text-embedding-3-small",
          input: texts.map((text) => text || " "),
          dimensions: 256,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok)
        throw new Error(
          `OpenAI embeddings failed (${response.status}): ${(await response.text()).slice(0, 200)}`,
        );
      const body = (await response.json()) as {
        data?: { index: number; embedding: number[] }[];
      };
      const out: Float32Array[] = [];
      for (const item of body.data ?? [])
        out[item.index] = Float32Array.from(item.embedding);
      return out;
    },
  };
}
