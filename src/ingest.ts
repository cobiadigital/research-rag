import type { Env } from "./env";
import { htmlToText } from "./html";
import { addDocument, type AddDocumentResult } from "./rag";

const MAX_FETCH_BYTES = 20 * 1024 * 1024;

export interface IngestMeta {
  title?: string;
  source?: string;
  tags?: string[];
  url?: string;
}

/** Turn raw bytes of any supported type into text, then add it to the index. */
export async function ingestBytes(
  env: Env,
  bytes: ArrayBuffer,
  contentType: string,
  filename: string,
  meta: IngestMeta,
): Promise<AddDocumentResult> {
  const type = contentType.split(";")[0].trim().toLowerCase();
  let text: string;
  let title = meta.title;

  if (type === "text/html" || type === "application/xhtml+xml" || /\.html?$/i.test(filename)) {
    const parsed = htmlToText(new TextDecoder().decode(bytes));
    text = parsed.text;
    title ||= parsed.title;
  } else if (type.startsWith("text/") || /\.(md|markdown|txt|csv|json)$/i.test(filename) || type === "application/json") {
    text = new TextDecoder().decode(bytes);
  } else {
    // PDFs, Office docs, images and more: Workers AI converts them to Markdown.
    const res = await env.AI.toMarkdown({ name: filename || "document", blob: new Blob([bytes], { type }) });
    if (res.format === "error") throw new Error(`Could not convert ${filename || type}: ${res.error}`);
    text = res.data;
  }

  return addDocument(env, {
    title: title || filename || meta.url || "Untitled",
    text,
    url: meta.url,
    source: meta.source,
    tags: meta.tags,
    mime: type || "application/octet-stream",
    original: bytes,
  });
}

export async function ingestUrl(env: Env, url: string, meta: IngestMeta): Promise<AddDocumentResult> {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Only http(s) URLs are supported");
  const res = await fetch(u.toString(), {
    headers: {
      "user-agent": "research-rag/1.0 (+https://github.com/cobiadigital/research-rag)",
      accept: "text/html,application/xhtml+xml,text/plain,text/markdown,application/pdf;q=0.9,*/*;q=0.5",
    },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`Fetch failed: HTTP ${res.status}`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_FETCH_BYTES) throw new Error(`File too large (${len} bytes)`);
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > MAX_FETCH_BYTES) throw new Error(`File too large (${bytes.byteLength} bytes)`);
  const filename = decodeURIComponent(u.pathname.split("/").pop() || u.hostname);
  return ingestBytes(env, bytes, res.headers.get("content-type") ?? "", filename, { ...meta, url: meta.url ?? url });
}
