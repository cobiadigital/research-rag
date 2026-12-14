# research-rag

A personal research library that Claude can search, running on Cloudflare Workers and exposed as a remote **MCP server**.

- **Hybrid search**: keyword search (SQLite FTS5 / BM25 in D1) for names, IDs, acronyms and exact quotes, plus semantic search (Vectorize + Workers AI embeddings) for meaning. Results are merged with reciprocal rank fusion.
- **Storage**: D1 holds documents, chunks and the keyword index. R2 keeps each original file. Vectorize holds the embeddings.
- **Ingest**: paste text, give a URL, or upload a file (PDF, DOCX, HTML, Markdown, text). PDFs and Office files are converted with Workers AI.
- **Auth**: a single bearer token (`MCP_TOKEN`), set once as a Worker secret.

## MCP tools

| Tool | What it does |
| --- | --- |
| `search` | Hybrid search. Options: `mode` (hybrid, semantic, keyword), `limit`, `source`, `doc_id`. Put "exact phrases" in quotes. |
| `read_document` | Read a document's chunks, either around a search hit (`around_chunk`) or paging (`start_chunk`). |
| `list_documents` | List documents, newest first, filter by `source` or title text. |
| `list_sources` | List source labels with counts. |
| `add_document` | Add text (notes, articles, transcripts). |
| `add_url` | Fetch a web page or file by URL and add it. |
| `delete_document` | Remove a document and everything derived from it. |

There is also a phone-friendly upload page at `/upload`.

## One-time setup (all from the Cloudflare dashboard, works on a phone)

1. **Create the Vectorize index** (the only resource not created automatically).
   Dashboard → **Storage & databases → Vectorize** (or search "Vectorize") → **Create index**:
   - Name: `research-rag-index`
   - Dimensions: `768`
   - Metric: `cosine`
2. **Connect the repo to Workers Builds.**
   Dashboard → **Workers & Pages → Create → Import a repository** → pick `cobiadigital/research-rag`.
   Keep the defaults (deploy command `npx wrangler deploy`). On the first deploy, the D1 database
   `research-rag-db` and the R2 bucket `research-rag-docs` are created and bound automatically.
   Workers AI needs no setup.
3. **Add the access token.** Open the `research-rag` Worker → **Settings → Variables and Secrets → Add**:
   - Type: **Secret**, Name: `MCP_TOKEN`, Value: a long random string (a password manager's generator works well).
   Secrets survive future deploys, so you only enter it once. Save the token in your password manager; you will paste it into Claude once.
4. **Check it.** Open `https://research-rag.<your-subdomain>.workers.dev/`. You should see `"configured": true`.
5. **Add it to Claude.** In Claude: **Settings → Connectors → Add custom connector**.
   - URL: `https://research-rag.<your-subdomain>.workers.dev/mcp`
   - Sign-in: **API key**, send as `Authorization: Bearer` (or choose **No sign-in** and add a request header `authorization` = `Bearer <token>`).
   The connector then works in Claude on web, desktop and mobile.

## Adding documents

- Ask Claude: "Add this article to my research library: https://…" or "Save these notes to my library under source `project-x`".
- Or open `/upload` on your phone, paste the token once (it is remembered on that device), and upload a file, a link, or text.
- Re-adding the same URL replaces the old copy.

New documents are searchable by keyword immediately and by meaning a few seconds later (Vectorize indexes asynchronously).

## Configuration

| Setting | Where | Default |
| --- | --- | --- |
| `MCP_TOKEN` | Secret (dashboard) | required |
| `EMBED_MODEL` | `vars` in `wrangler.jsonc` | `@cf/google/embeddinggemma-2` (768 dims) |

If you change the embedding model, its output size must match the Vectorize index dimensions, and existing documents must be re-added.

## Limits and notes

- Sized for a personal corpus (thousands of documents). Each document is capped at 2 million characters; URL fetches at 20 MB.
- The database schema is created automatically on first use, so there are no migrations to run.
- Source and doc filters are applied after retrieval, which is fine at this scale.

## Development

```sh
npm install
npm test          # unit + end-to-end tests with in-memory fakes for D1, R2, Vectorize and AI
npm run typecheck
cp .dev.vars.example .dev.vars && npm run dev
```
