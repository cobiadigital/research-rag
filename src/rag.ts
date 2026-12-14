import { chunkText } from "./chunk";
import { ensureSchema, getChunksByIds, type ChunkWithDoc, type DocumentRow } from "./db";
import { embed, embedModel, formatDocument, formatQuery } from "./embed";
import type { Env } from "./env";
import { reciprocalRankFusion, toFtsQuery } from "./fusion";

export const MAX_DOC_CHARS = 2_000_000;

export interface AddDocumentInput {
  title: string;
  text: string;
  url?: string;
  source?: string;
  tags?: string[];
  mime?: string;
  /** Raw bytes to keep in R2 (e.g. the original HTML). Defaults to the text. */
  original?: ArrayBuffer | string;
}

export interface AddDocumentResult {
  id: string;
  title: string;
  chunks: number;
  chars: number;
  replaced?: string;
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

export async function addDocument(env: Env, input: AddDocumentInput): Promise<AddDocumentResult> {
  await ensureSchema(env);
  const text = input.text ?? "";
  if (!text.trim()) throw new Error("Document text is empty");
  if (text.length > MAX_DOC_CHARS) throw new Error(`Document is too long (${text.length} chars, max ${MAX_DOC_CHARS})`);

  // Re-adding the same URL replaces the old copy instead of duplicating it.
  let replaced: string | undefined;
  if (input.url) {
    const prev = await env.DB.prepare("SELECT id FROM documents WHERE url = ?").bind(input.url).first<{ id: string }>();
    if (prev) {
      await deleteDocument(env, prev.id);
      replaced = prev.id;
    }
  }

  const id = newId();
  const title = input.title.trim() || input.url || "Untitled";
  const chunks = chunkText(text);
  const model = embedModel(env);
  const vectors = await embed(env, chunks.map((c) => formatDocument(model, title, c)));

  const r2Key = `docs/${id}`;
  await env.DOCS.put(r2Key, input.original ?? text, {
    httpMetadata: { contentType: input.mime ?? "text/plain; charset=utf-8" },
    customMetadata: { title: title.slice(0, 200), ...(input.url ? { url: input.url } : {}) },
  });

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO documents (id, title, url, source, tags, mime, r2_key, chunk_count, char_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      title,
      input.url ?? null,
      input.source ?? null,
      input.tags?.length ? JSON.stringify(input.tags) : null,
      input.mime ?? "text/plain",
      r2Key,
      chunks.length,
      text.length,
    ),
  ];
  chunks.forEach((c, i) => {
    const cid = `${id}:${i}`;
    stmts.push(env.DB.prepare("INSERT INTO chunks (id, doc_id, idx, text) VALUES (?, ?, ?, ?)").bind(cid, id, i, c));
    stmts.push(
      env.DB.prepare("INSERT INTO chunks_fts (text, title, chunk_id, doc_id) VALUES (?, ?, ?, ?)").bind(c, title, cid, id),
    );
  });
  for (let i = 0; i < stmts.length; i += 200) await env.DB.batch(stmts.slice(i, i + 200));

  const vecs: VectorizeVector[] = vectors.map((values, i) => ({
    id: `${id}:${i}`,
    values,
    metadata: { doc_id: id, ...(input.source ? { source: input.source } : {}) },
  }));
  for (let i = 0; i < vecs.length; i += 500) await env.VECTORIZE.upsert(vecs.slice(i, i + 500));

  return { id, title, chunks: chunks.length, chars: text.length, ...(replaced ? { replaced } : {}) };
}

export async function deleteDocument(env: Env, id: string): Promise<boolean> {
  await ensureSchema(env);
  const doc = await env.DB.prepare("SELECT id, r2_key, chunk_count FROM documents WHERE id = ?")
    .bind(id)
    .first<{ id: string; r2_key: string | null; chunk_count: number }>();
  if (!doc) return false;
  const { results } = await env.DB.prepare("SELECT id FROM chunks WHERE doc_id = ?").bind(id).all<{ id: string }>();
  const chunkIds = results.map((r) => r.id);
  for (let i = 0; i < chunkIds.length; i += 500) await env.VECTORIZE.deleteByIds(chunkIds.slice(i, i + 500));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM chunks_fts WHERE doc_id = ?").bind(id),
    env.DB.prepare("DELETE FROM chunks WHERE doc_id = ?").bind(id),
    env.DB.prepare("DELETE FROM documents WHERE id = ?").bind(id),
  ]);
  if (doc.r2_key) await env.DOCS.delete(doc.r2_key);
  return true;
}

export type SearchMode = "hybrid" | "semantic" | "keyword";

export interface SearchOptions {
  limit?: number;
  mode?: SearchMode;
  source?: string;
  docId?: string;
}

export interface SearchHit {
  chunk_id: string;
  doc_id: string;
  title: string;
  url: string | null;
  source: string | null;
  chunk_index: number;
  score: number;
  matched_by: string[];
  text: string;
}

const CANDIDATES = 40;

export async function search(env: Env, query: string, opts: SearchOptions = {}): Promise<SearchHit[]> {
  await ensureSchema(env);
  const limit = Math.max(1, Math.min(opts.limit ?? 8, 30));
  const mode = opts.mode ?? "hybrid";

  const [semanticIds, keywordIds] = await Promise.all([
    mode === "keyword" ? Promise.resolve([]) : semanticSearch(env, query, opts),
    mode === "semantic" ? Promise.resolve([]) : keywordSearch(env, query, opts),
  ]);

  const fused = reciprocalRankFusion([{ ids: semanticIds }, { ids: keywordIds }]);
  const chunks = await getChunksByIds(env, fused.map((f) => f.id));

  const hits: SearchHit[] = [];
  for (const f of fused) {
    const c = chunks.get(f.id);
    if (!c || !passesFilters(c, opts)) continue;
    hits.push(toHit(c, f.score, [f.ranks[0] ? "semantic" : "", f.ranks[1] ? "keyword" : ""].filter(Boolean)));
    if (hits.length >= limit) break;
  }
  return hits;
}

function passesFilters(c: ChunkWithDoc, opts: SearchOptions) {
  if (opts.source && c.source !== opts.source) return false;
  if (opts.docId && c.doc_id !== opts.docId) return false;
  return true;
}

function toHit(c: ChunkWithDoc, score: number, matchedBy: string[]): SearchHit {
  return {
    chunk_id: c.id,
    doc_id: c.doc_id,
    title: c.title,
    url: c.url,
    source: c.source,
    chunk_index: c.idx,
    score: Math.round(score * 10000) / 10000,
    matched_by: matchedBy,
    text: c.text,
  };
}

async function semanticSearch(env: Env, query: string, opts: SearchOptions): Promise<string[]> {
  const [vector] = await embed(env, [formatQuery(embedModel(env), query)]);
  // Filters are applied after the D1 lookup, so fetch extra candidates when filtering.
  const topK = opts.source || opts.docId ? 100 : CANDIDATES;
  const res = await env.VECTORIZE.query(vector, { topK, returnMetadata: "none", returnValues: false });
  return res.matches.map((m) => m.id);
}

async function keywordSearch(env: Env, query: string, opts: SearchOptions): Promise<string[]> {
  const match = toFtsQuery(query);
  if (!match) return [];
  let sql = `SELECT f.chunk_id FROM chunks_fts f`;
  const binds: unknown[] = [match];
  const where = ["chunks_fts MATCH ?"];
  if (opts.source) {
    sql += ` JOIN documents d ON d.id = f.doc_id`;
    where.push("d.source = ?");
    binds.push(opts.source);
  }
  if (opts.docId) {
    where.push("f.doc_id = ?");
    binds.push(opts.docId);
  }
  sql += ` WHERE ${where.join(" AND ")} ORDER BY bm25(chunks_fts, 1.0, 0.5) LIMIT ${CANDIDATES}`;
  const { results } = await env.DB.prepare(sql).bind(...binds).all<{ chunk_id: string }>();
  return results.map((r) => r.chunk_id);
}

export async function getDocument(env: Env, id: string) {
  await ensureSchema(env);
  return env.DB.prepare("SELECT * FROM documents WHERE id = ?").bind(id).first<DocumentRow>();
}

/** Return the chunks of a document between two indexes (inclusive), joined into readable text. */
export async function readChunks(env: Env, docId: string, from: number, to: number) {
  await ensureSchema(env);
  const { results } = await env.DB.prepare(
    "SELECT idx, text FROM chunks WHERE doc_id = ? AND idx BETWEEN ? AND ? ORDER BY idx",
  )
    .bind(docId, from, to)
    .all<{ idx: number; text: string }>();
  return results;
}

export async function listDocuments(env: Env, opts: { source?: string; query?: string; limit?: number; offset?: number }) {
  await ensureSchema(env);
  const where: string[] = [];
  const binds: unknown[] = [];
  if (opts.source) {
    where.push("source = ?");
    binds.push(opts.source);
  }
  if (opts.query) {
    where.push("(title LIKE ? OR url LIKE ? OR tags LIKE ?)");
    const like = `%${opts.query}%`;
    binds.push(like, like, like);
  }
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  const offset = Math.max(0, opts.offset ?? 0);
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [rows, total] = await Promise.all([
    env.DB.prepare(
      `SELECT id, title, url, source, tags, chunk_count, char_count, created_at FROM documents ${whereSql}
       ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`,
    )
      .bind(...binds)
      .all<DocumentRow>(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM documents ${whereSql}`).bind(...binds).first<{ n: number }>(),
  ]);
  return { total: total?.n ?? 0, documents: rows.results };
}

export async function listSources(env: Env) {
  await ensureSchema(env);
  const { results } = await env.DB.prepare(
    `SELECT COALESCE(source, '(none)') AS source, COUNT(*) AS documents, SUM(chunk_count) AS chunks
     FROM documents GROUP BY source ORDER BY documents DESC`,
  ).all<{ source: string; documents: number; chunks: number }>();
  return results;
}
