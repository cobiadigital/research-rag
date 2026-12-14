import type { Env } from "./env";

/** Read the token from `Authorization: Bearer <t>` or `x-api-key: <t>`. */
export function tokenFrom(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (auth) {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m) return m[1].trim();
  }
  return request.headers.get("x-api-key")?.trim() || null;
}

export async function isAuthorized(request: Request, env: Env): Promise<boolean> {
  const expected = env.MCP_TOKEN;
  const given = tokenFrom(request);
  if (!expected || !given) return false;
  return timingSafeEqual(given, expected);
}

async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  // Hash both so lengths match, then compare in constant time.
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
