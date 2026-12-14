import { createMcpHandler } from "@modelcontextprotocol/server";
import { isAuthorized } from "./auth";
import type { Env } from "./env";
import { ingestBytes, ingestUrl } from "./ingest";
import { buildServer } from "./mcp";
import { addDocument } from "./rag";
import { UPLOAD_PAGE } from "./upload-page";
import { VERSION } from "./version";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, x-api-key, content-type, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json", ...CORS },
  });
}

function unauthorized(env: Env): Response {
  if (!env.MCP_TOKEN) {
    return jsonResponse({ error: "Server not configured: add an MCP_TOKEN secret in the Cloudflare dashboard." }, 503);
  }
  return new Response(JSON.stringify({ error: "Missing or invalid token" }), {
    status: 401,
    headers: { "content-type": "application/json", "www-authenticate": 'Bearer realm="research-rag"', ...CORS },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === "/" || url.pathname === "/health") {
      return jsonResponse({
        name: "research-rag",
        version: VERSION,
        mcp_endpoint: `${url.origin}/mcp`,
        upload_page: `${url.origin}/upload`,
        configured: Boolean(env.MCP_TOKEN),
      });
    }

    if (url.pathname === "/upload" && request.method === "GET") {
      return new Response(UPLOAD_PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
    }

    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      if (!(await isAuthorized(request, env))) return unauthorized(env);
      const handler = createMcpHandler(() => buildServer(env), { legacy: "stateless" });
      const res = await handler.fetch(request);
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }

    if (url.pathname === "/api/upload" && request.method === "POST") {
      if (!(await isAuthorized(request, env))) return unauthorized(env);
      try {
        return jsonResponse({ added: await handleUpload(request, env) });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
} satisfies ExportedHandler<Env>;

async function handleUpload(request: Request, env: Env) {
  const form = await request.formData();
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  const tags = str("tags")
    ?.split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const meta = { title: str("title"), source: str("source"), tags };

  const file = form.get("file");
  if (file && typeof file !== "string" && file.size > 0) {
    return ingestBytes(env, await file.arrayBuffer(), file.type, file.name, meta);
  }
  const link = str("url");
  if (link) return ingestUrl(env, link, meta);
  const text = str("text");
  if (text) return addDocument(env, { ...meta, title: meta.title ?? text.slice(0, 80), text });
  throw new Error("Provide a file, a url, or some text.");
}
