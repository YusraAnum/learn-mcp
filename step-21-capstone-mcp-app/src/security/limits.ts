// Limits on the whole of /mcp, checked before the server looks anything up.
// The limit on changes (20 a minute) is separate and strict: src/state/.
import { env } from "cloudflare:workers";
import type { JWTPayload } from "jose";
import { tenantObjectName } from "../tenant/names";

/** Far more than any tool here needs: the largest input is a list of products and quantities. */
export const MAX_BODY_BYTES = 64 * 1024;

const refusal = (status: number, message: string, headers?: HeadersInit) =>
  Response.json({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }, { status, headers });

/**
 * Counts one request of this person in this company. Cloudflare counts per
 * location and catches up a moment later, so it stops a loop or a flood, and
 * isn't exact. That is enough for reading.
 */
export async function overRequestLimit(claims: JWTPayload): Promise<Response | null> {
  if (typeof claims.sub !== "string" || typeof claims.org_id !== "string") return null; // refused a moment later
  const { REQUEST_LIMIT } = env as unknown as { REQUEST_LIMIT: RateLimit };
  const { success } = await REQUEST_LIMIT.limit({ key: tenantObjectName({ orgId: claims.org_id, userId: claims.sub }) });
  return success ? null : refusal(429, "Too many requests. Wait a minute, then try again.", { "Retry-After": "60" });
}

/** The request with its body read, or 413. It stops reading at the limit, whatever Content-Length says. */
export async function withLimitedBody(request: Request): Promise<Request | Response> {
  if (!request.body) return request;
  const tooLarge = () => refusal(413, `The request is larger than ${MAX_BODY_BYTES / 1024} KB. Nothing was done.`);
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return tooLarge();
    chunks.push(chunk);
  }
  return new Request(request, { body: new Blob(chunks as BlobPart[]) });
}
