import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Env } from "./env";
import { ingestUrl } from "./ingest";
import { addDocument, deleteDocument, getDocument, listDocuments, listSources, readChunks, search } from "./rag";
import { VERSION } from "./version";

const json = (data: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
});
const fail = (message: string): CallToolResult => ({ isError: true, content: [{ type: "text", text: message }] });

async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

export function buildServer(env: Env): McpServer {
  const server = new McpServer(
    { name: "research-rag", version: VERSION },
    {
      instructions:
        "A personal research library. Use `search` first (hybrid keyword + semantic). " +
        "Cite results by title and url. Use `read_document` to read around a hit (pass the hit's chunk_index), " +
        "and quote exact text from it rather than paraphrasing when precision matters. " +
        "Put quotes around exact names, IDs or phrases in a query to require them.",
    },
  );

  server.registerTool(
    "search",
    {
      title: "Search the research library",
      description:
        "Hybrid search over all documents. Combines keyword (BM25, good for names, IDs, acronyms, exact phrases in \"quotes\") " +
        "with semantic vector search (good for concepts and paraphrases), merged by reciprocal rank fusion. " +
        "Returns the best matching passages with doc_id, title, url and chunk_index.",
      inputSchema: z.object({
        query: z.string().min(1).describe("What to look for. Natural language, keywords, or \"exact phrases\"."),
        limit: z.number().int().min(1).max(30).optional().describe("Max passages to return (default 8)."),
        mode: z
          .enum(["hybrid", "semantic", "keyword"])
          .optional()
          .describe("hybrid (default), semantic only, or keyword only."),
        source: z.string().optional().describe("Only search documents with this source label."),
        doc_id: z.string().optional().describe("Only search inside this document."),
      }),
      annotations: READ_ONLY,
    },
    ({ query, limit, mode, source, doc_id }) =>
      guard(async () => {
        const hits = await search(env, query, { limit, mode, source, docId: doc_id });
        if (!hits.length) return json({ query, results: [], note: "No matches. Try different words or mode=semantic." });
        return json({ query, results: hits });
      }),
  );

  server.registerTool(
    "read_document",
    {
      title: "Read a document",
      description:
        "Read the text of a document by doc_id. By default returns the first chunks; pass around_chunk (a search hit's " +
        "chunk_index) to read the passages surrounding a hit, or start_chunk to page through.",
      inputSchema: z.object({
        doc_id: z.string(),
        around_chunk: z.number().int().min(0).optional().describe("Center the window on this chunk index."),
        start_chunk: z.number().int().min(0).optional().describe("First chunk to return when paging."),
        max_chunks: z.number().int().min(1).max(40).optional().describe("How many chunks to return (default 6)."),
      }),
      annotations: READ_ONLY,
    },
    ({ doc_id, around_chunk, start_chunk, max_chunks }) =>
      guard(async () => {
        const doc = await getDocument(env, doc_id);
        if (!doc) return fail(`No document with id ${doc_id}`);
        const n = max_chunks ?? 6;
        let from = start_chunk ?? 0;
        if (around_chunk !== undefined) from = Math.max(0, around_chunk - Math.floor((n - 1) / 2));
        const to = Math.min(doc.chunk_count - 1, from + n - 1);
        const chunks = await readChunks(env, doc_id, from, to);
        return json({
          doc_id,
          title: doc.title,
          url: doc.url,
          source: doc.source,
          tags: doc.tags ? JSON.parse(doc.tags) : [],
          total_chunks: doc.chunk_count,
          showing: { from, to },
          next_start_chunk: to + 1 < doc.chunk_count ? to + 1 : null,
          // Chunks overlap slightly so text at a boundary is never lost.
          chunks: chunks.map((c) => ({ chunk_index: c.idx, text: c.text })),
        });
      }),
  );

  server.registerTool(
    "list_documents",
    {
      title: "List documents",
      description: "List documents in the library, newest first. Optionally filter by source or a title/url/tag substring.",
      inputSchema: z.object({
        source: z.string().optional(),
        title_contains: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      }),
      annotations: READ_ONLY,
    },
    ({ source, title_contains, limit, offset }) =>
      guard(async () => json(await listDocuments(env, { source, query: title_contains, limit, offset }))),
  );

  server.registerTool(
    "list_sources",
    {
      title: "List sources",
      description: "List the source labels used to group documents, with document and chunk counts.",
      annotations: READ_ONLY,
    },
    () => guard(async () => json({ sources: await listSources(env) })),
  );

  server.registerTool(
    "add_document",
    {
      title: "Add a document",
      description:
        "Add text (notes, an article, a transcript, Markdown) to the library. It is chunked, embedded and indexed. " +
        "New text is searchable by keyword at once and by meaning within a few seconds.",
      inputSchema: z.object({
        title: z.string().min(1),
        text: z.string().min(1),
        url: z.string().url().optional().describe("Where the text came from. Re-adding the same url replaces the old copy."),
        source: z.string().optional().describe("A grouping label, e.g. 'papers', 'notes', 'project-x'."),
        tags: z.array(z.string()).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (args) => guard(async () => json({ added: await addDocument(env, args) })),
  );

  server.registerTool(
    "add_url",
    {
      title: "Add a web page or file by URL",
      description:
        "Fetch a URL and add it to the library. Handles web pages, plain text/Markdown, and files like PDF or DOCX " +
        "(converted to text). Re-adding the same url replaces the old copy.",
      inputSchema: z.object({
        url: z.string().url(),
        title: z.string().optional().describe("Override the page title."),
        source: z.string().optional(),
        tags: z.array(z.string()).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ url, title, source, tags }) => guard(async () => json({ added: await ingestUrl(env, url, { title, source, tags }) })),
  );

  server.registerTool(
    "delete_document",
    {
      title: "Delete a document",
      description: "Permanently remove a document, its chunks, vectors and stored original.",
      inputSchema: z.object({ doc_id: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    ({ doc_id }) =>
      guard(async () => ((await deleteDocument(env, doc_id)) ? json({ deleted: doc_id }) : fail(`No document with id ${doc_id}`))),
  );

  return server;
}
