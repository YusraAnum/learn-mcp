// Our own transport for Client ID Metadata Documents (CIMD).
//
// When a client such as ChatGPT connects, its client_id is an HTTPS URL
// (for example https://chatgpt.com/oauth/client.json). Better Auth's cimd()
// plugin fetches that URL to learn the client's name and redirect URIs. The
// plugin leaves the network call to us, because a safe fetch depends on the
// runtime. Better Auth's bundled fetcher is Node-only, so this is the Workers one.
//
// Why each rule exists:
// - HTTPS only, no credentials in the URL: the spec requires an HTTPS client_id.
// - No redirects: a redirect could send our server somewhere the client_id
//   never named (a classic server-side request forgery trick). 304 Not
//   Modified is not a redirect: cimd() revalidates a cached document with
//   If-None-Match, so 304 must pass through.
// - A timeout and a size cap: a slow or huge document must not tie up the Worker.
// - On Workers, outbound fetch() cannot reach private or internal addresses,
//   which covers the "reject special-use addresses" rule the plugin asks for.

const TIMEOUT_MS = 5_000;
export const MAX_DOCUMENT_BYTES = 5 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export class CimdFetchError extends Error {}

export async function workersCimdFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol !== "https:") {
    throw new CimdFetchError(`Refusing non-HTTPS metadata URL: ${url.origin}`);
  }
  if (url.username || url.password) {
    throw new CimdFetchError("Refusing a metadata URL that carries credentials");
  }

  const response = await fetch(input, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (REDIRECT_STATUSES.has(response.status)) {
    throw new CimdFetchError(
      `Refusing redirect (${response.status}) from metadata URL ${url.origin}${url.pathname}`,
    );
  }
  // 304 has no body: hand it back so cimd() keeps its cached copy.
  if (response.status === 304) return response;

  // Read at most MAX_DOCUMENT_BYTES, even if Content-Length lies or is missing.
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_DOCUMENT_BYTES) {
    throw new CimdFetchError("Metadata document is larger than 5 KB");
  }
  const body = await readCapped(response, MAX_DOCUMENT_BYTES);
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

async function readCapped(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new CimdFetchError("Metadata document is larger than 5 KB");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
