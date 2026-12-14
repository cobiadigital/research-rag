// In-memory stand-ins for D1, R2, Vectorize and Workers AI so the whole
// pipeline can be tested in Node without a Cloudflare account.
import { DatabaseSync } from "node:sqlite";
import type { Env } from "../src/env";

class FakeStmt {
  constructor(private db: DatabaseSync, private sql: string, private params: unknown[] = []) {}
  bind(...p: unknown[]) {
    return new FakeStmt(this.db, this.sql, p);
  }
  private run_() {
    return this.db.prepare(this.sql);
  }
  async all<T>() {
    const s = this.run_();
    const isRead = /^\s*(select|with)/i.test(this.sql);
    if (isRead) return { results: s.all(...(this.params as any[])) as T[], success: true };
    s.run(...(this.params as any[]));
    return { results: [] as T[], success: true };
  }
  async first<T>() {
    return ((this.run_().get(...(this.params as any[])) as T) ?? null) as T | null;
  }
  async run() {
    return this.all();
  }
}

export function fakeD1(): D1Database {
  const db = new DatabaseSync(":memory:");
  return {
    prepare: (sql: string) => new FakeStmt(db, sql),
    batch: async (stmts: FakeStmt[]) => {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.all());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  } as unknown as D1Database;
}

export function fakeR2(): R2Bucket & { store: Map<string, unknown> } {
  const store = new Map<string, unknown>();
  return {
    store,
    put: async (k: string, v: unknown) => void store.set(k, v),
    delete: async (k: string) => void store.delete(k),
    get: async (k: string) => store.get(k) ?? null,
  } as any;
}

export function fakeVectorize(): VectorizeIndex & { store: Map<string, number[]> } {
  const store = new Map<string, number[]>();
  return {
    store,
    upsert: async (vs: VectorizeVector[]) => {
      for (const v of vs) store.set(v.id, Array.from(v.values as number[]));
      return { ids: vs.map((v) => v.id), count: vs.length };
    },
    deleteByIds: async (ids: string[]) => {
      ids.forEach((id) => store.delete(id));
      return { ids, count: ids.length };
    },
    query: async (q: number[], opts: { topK: number }) => {
      const matches = [...store.entries()]
        .map(([id, v]) => ({ id, score: cosine(q, v) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, opts.topK);
      return { matches, count: matches.length };
    },
  } as any;
}

function cosine(a: number[], b: number[]) {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return d / (Math.sqrt(na * nb) || 1);
}

/** Bag-of-words hashed embedding: crude, but similar texts get similar vectors. */
export function fakeAI(): Ai & { calls: any[] } {
  const calls: any[] = [];
  const vec = (t: string) => {
    const v = new Array(64).fill(0);
    const body = t.replace(/^task: search result \| query: |^title: .*? \| text: /, "");
    for (const w of body.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      let h = 0;
      for (const c of w) h = (h * 31 + c.charCodeAt(0)) >>> 0;
      v[h % 64] += 1;
    }
    return v;
  };
  return {
    calls,
    run: async (model: string, input: any) => {
      calls.push({ model, input });
      const texts: string[] = input.input ?? input.text;
      // Mimic the OpenAI-style shape of embeddinggemma-2.
      return { object: "list", data: texts.map((t, i) => ({ index: i, embedding: vec(t) })) };
    },
    toMarkdown: async (f: { name: string }) => ({ id: "1", name: f.name, mimeType: "x", format: "markdown", tokens: 1, data: "converted" }),
  } as any;
}

export function fakeEnv(): Env {
  return { DB: fakeD1(), DOCS: fakeR2(), VECTORIZE: fakeVectorize(), AI: fakeAI(), MCP_TOKEN: "secret-token" };
}
