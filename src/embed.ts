import type { Env } from "./env";

export const DEFAULT_EMBED_MODEL = "@cf/google/embeddinggemma-2";
const BATCH = 32;

export function embedModel(env: Env): string {
  return env.EMBED_MODEL || DEFAULT_EMBED_MODEL;
}

/** EmbeddingGemma models are trained with task prefixes; others get plain text. */
function isGemma(model: string) {
  return model.includes("embeddinggemma");
}

export function formatQuery(model: string, q: string): string {
  return isGemma(model) ? `task: search result | query: ${q}` : q;
}

export function formatDocument(model: string, title: string, text: string): string {
  return isGemma(model) ? `title: ${title || "none"} | text: ${text}` : text;
}

export async function embed(env: Env, texts: string[]): Promise<number[][]> {
  const model = embedModel(env);
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    // Model ids are typed as a union in workers-types; allow any configured model.
    const res = (await env.AI.run(model as any, embedInput(model, batch) as any)) as unknown;
    out.push(...parseEmbeddings(res, batch.length));
  }
  return out;
}

/** Newer OpenAI-style models take `input`; the classic ones (bge, gemma-300m) take `text`. */
export function embedInput(model: string, batch: string[]): Record<string, unknown> {
  return /embeddinggemma-2|openai|gpt/i.test(model) ? { input: batch } : { text: batch };
}

/**
 * Workers AI embedding models return either { data: number[][] } (bge, qwen)
 * or an OpenAI-style { data: [{ embedding: number[] }] } (embeddinggemma-2).
 */
export function parseEmbeddings(res: unknown, expected: number): number[][] {
  const data = (res as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new Error("Embedding response had no data array");
  const vecs = data.map((d: any) => {
    if (Array.isArray(d)) return d as number[];
    if (d && Array.isArray(d.embedding)) return d.embedding as number[];
    throw new Error("Unrecognized embedding format");
  });
  if (vecs.length !== expected) {
    throw new Error(`Expected ${expected} embeddings, got ${vecs.length}`);
  }
  return vecs;
}
