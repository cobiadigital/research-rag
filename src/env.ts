export interface Env {
  DB: D1Database;
  DOCS: R2Bucket;
  VECTORIZE: VectorizeIndex;
  AI: Ai;
  /** Bearer token Claude must send. Set as a secret in the Cloudflare dashboard. */
  MCP_TOKEN?: string;
  /** Workers AI embedding model. Must match the Vectorize index dimensions. */
  EMBED_MODEL?: string;
}
