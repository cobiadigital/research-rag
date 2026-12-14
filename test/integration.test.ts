import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";
import { fakeEnv } from "./fakes";

let env: Env;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

async function mcp(method: string, params: unknown = {}, token = "secret-token") {
  const res = await worker.fetch(
    new Request("https://rag.example.workers.dev/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    env,
    ctx,
  );
  const text = await res.text();
  // The server may answer as plain JSON or as a one-event SSE stream.
  const json = text.startsWith("{") ? text : text.match(/^data: (.*)$/m)?.[1];
  return { status: res.status, text, body: json ? JSON.parse(json) : text };
}

async function call(name: string, args: Record<string, unknown>) {
  const r = await mcp("tools/call", { name, arguments: args });
  const result = r.body.result;
  if (!result) throw new Error(r.text);
  return { isError: result.isError, data: result.isError ? result.content[0].text : JSON.parse(result.content[0].text) };
}

const DOC_A = `Photosynthesis converts light energy into chemical energy stored in glucose.
Chlorophyll in the chloroplasts absorbs sunlight.

The Calvin cycle fixes carbon dioxide into sugars.`;
const DOC_B = `HTTP semantics are defined in RFC 9110. It covers methods, status codes and headers.

Caching is specified separately in RFC 9111.`;

describe("worker", () => {
  beforeEach(() => {
    env = fakeEnv();
  });

  it("rejects requests without the token", async () => {
    const r = await mcp("tools/list", {}, "wrong");
    expect(r.status).toBe(401);
  });

  it("returns 503 when no token is configured", async () => {
    env.MCP_TOKEN = undefined;
    const r = await mcp("tools/list");
    expect(r.status).toBe(503);
  });

  it("initializes and lists tools", async () => {
    const init = await mcp("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.status).toBe(200);
    expect(init.body.result.serverInfo.name).toBe("research-rag");
    const list = await mcp("tools/list");
    const names = list.body.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["add_document", "add_url", "delete_document", "list_documents", "list_sources", "read_document", "search"]);
  });

  it("adds, searches (hybrid/keyword/semantic), reads, lists and deletes", async () => {
    const a = await call("add_document", { title: "Plants", text: DOC_A, source: "biology", tags: ["bio"] });
    const b = await call("add_document", { title: "HTTP", text: DOC_B, source: "web", url: "https://example.com/http" });
    expect(a.data.added.chunks).toBe(1);
    const docB = b.data.added.id;

    const kw = await call("search", { query: '"RFC 9111"', mode: "keyword" });
    expect(kw.data.results[0].doc_id).toBe(docB);
    expect(kw.data.results[0].matched_by).toEqual(["keyword"]);

    const sem = await call("search", { query: "chlorophyll sunlight", mode: "semantic" });
    expect(sem.data.results[0].title).toBe("Plants");

    const hy = await call("search", { query: "RFC 9110 status codes" });
    expect(hy.data.results[0].doc_id).toBe(docB);
    expect(hy.data.results[0].matched_by).toEqual(["semantic", "keyword"]);

    const filtered = await call("search", { query: "energy", source: "web" });
    expect(filtered.data.results.every((h: { source: string }) => h.source === "web")).toBe(true);

    const read = await call("read_document", { doc_id: docB, around_chunk: 0 });
    expect(read.data.chunks[0].text).toContain("RFC 9110");

    const list = await call("list_documents", {});
    expect(list.data.total).toBe(2);
    const sources = await call("list_sources", {});
    expect(sources.data.sources.map((s: { source: string }) => s.source).sort()).toEqual(["biology", "web"]);

    // Re-adding the same URL replaces the old document.
    const b2 = await call("add_document", { title: "HTTP v2", text: DOC_B + "\n\nExtra.", url: "https://example.com/http" });
    expect(b2.data.added.replaced).toBe(docB);
    expect((await call("list_documents", {})).data.total).toBe(2);

    const del = await call("delete_document", { doc_id: b2.data.added.id });
    expect(del.data.deleted).toBe(b2.data.added.id);
    const after = await call("search", { query: "RFC 9110", mode: "keyword" });
    expect(after.data.results).toEqual([]);
    expect((env.VECTORIZE as any).store.size).toBe(1);

    const missing = await call("read_document", { doc_id: "nope" });
    expect(missing.isError).toBe(true);
  });

  it("chunks long documents and pages through them", async () => {
    const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i}. ` + "Lorem ipsum dolor sit amet. ".repeat(10)).join("\n\n");
    const r = await call("add_document", { title: "Long", text: long });
    expect(r.data.added.chunks).toBeGreaterThan(5);
    const page = await call("read_document", { doc_id: r.data.added.id, start_chunk: 0, max_chunks: 2 });
    expect(page.data.chunks).toHaveLength(2);
    expect(page.data.next_start_chunk).toBe(2);
  });

  it("accepts uploads from the web form", async () => {
    const form = new FormData();
    form.set("text", "A quick note about Vectorize and D1.");
    form.set("source", "notes");
    const res = await worker.fetch(
      new Request("https://rag.example.workers.dev/api/upload", {
        method: "POST",
        headers: { authorization: "Bearer secret-token" },
        body: form,
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { added: { chunks: number } };
    expect(body.added.chunks).toBe(1);
  });

  it("serves the health and upload pages", async () => {
    const h = await worker.fetch(new Request("https://x.dev/"), env, ctx);
    expect(((await h.json()) as { configured: boolean }).configured).toBe(true);
    const u = await worker.fetch(new Request("https://x.dev/upload"), env, ctx);
    expect(await u.text()).toContain("<form");
  });
});
