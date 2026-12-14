import type { Env } from "./env";

/**
 * Schema is created on first use, so there are no migrations to run by hand.
 * Each statement is idempotent.
 */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    url TEXT,
    source TEXT,
    tags TEXT,
    mime TEXT,
    r2_key TEXT,
    chunk_count INTEGER NOT NULL DEFAULT 0,
    char_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS documents_source ON documents(source)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS documents_url ON documents(url) WHERE url IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS chunks (
    id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    text TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(doc_id, idx)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
    text, title, chunk_id UNINDEXED, doc_id UNINDEXED,
    tokenize = 'porter unicode61'
  )`,
];

const ready = new WeakMap<D1Database, Promise<void>>();

export function ensureSchema(env: Env): Promise<void> {
  let p = ready.get(env.DB);
  if (!p) {
    p = env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)))
      .then(() => undefined)
      .catch((e) => {
        ready.delete(env.DB);
        throw e;
      });
    ready.set(env.DB, p);
  }
  return p;
}

export interface DocumentRow {
  id: string;
  title: string;
  url: string | null;
  source: string | null;
  tags: string | null;
  mime: string | null;
  r2_key: string | null;
  chunk_count: number;
  char_count: number;
  created_at: string;
}

export interface ChunkRow {
  id: string;
  doc_id: string;
  idx: number;
  text: string;
}

export interface ChunkWithDoc extends ChunkRow {
  title: string;
  url: string | null;
  source: string | null;
}

/** Fetch chunks (with their document info) by id, in no particular order. */
export async function getChunksByIds(env: Env, ids: string[]): Promise<Map<string, ChunkWithDoc>> {
  const out = new Map<string, ChunkWithDoc>();
  // D1 caps bound parameters per statement at 100.
  for (let i = 0; i < ids.length; i += 90) {
    const batch = ids.slice(i, i + 90);
    const sql = `SELECT c.id, c.doc_id, c.idx, c.text, d.title, d.url, d.source
                 FROM chunks c JOIN documents d ON d.id = c.doc_id
                 WHERE c.id IN (${batch.map(() => "?").join(",")})`;
    const { results } = await env.DB.prepare(sql).bind(...batch).all<ChunkWithDoc>();
    for (const r of results) out.set(r.id, r);
  }
  return out;
}
