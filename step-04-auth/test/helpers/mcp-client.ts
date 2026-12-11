// Test helpers: sign a user in through the real OAuth flow (the same steps
// Claude or ChatGPT take), then call /mcp with the token. Everything runs
// inside the Workers runtime against the Worker in src/index.ts.
import { SELF } from "cloudflare:test";

// Must match BETTER_AUTH_URL, because tokens are issued for this origin's /mcp.
export const BASE = "http://localhost:8787";
export const MCP_URL = `${BASE}/mcp`;
const REDIRECT = "http://127.0.0.1:33418/callback";

export interface SignedIn {
  token: string;
  cookie: string;
  userId: string;
  /** The consent page URL the server sent the browser to (signed query). */
  consentUrl: string;
}

let counter = 0;
/** A distinct client IP per simulated user, as Cloudflare sets in production. */
export function uniqueIp(): string {
  counter += 1;
  return `203.0.113.${counter % 250}`;
}

/** A unique email per call, so tests never collide on a user. */
export function uniqueEmail(label: string): string {
  counter += 1;
  return `${label}-${Date.now()}-${counter}@example.test`;
}

async function json(res: Response): Promise<Record<string, any>> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Expected JSON from ${res.url} (${res.status}): ${text.slice(0, 200)}`);
  }
}

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return btoa(String.fromCharCode(...array)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Creates a new user and returns an access token for /mcp. */
export async function signUpAndConnect(email = uniqueEmail("user")): Promise<SignedIn> {
  // One IP for this user's whole sign-in, so the rate limits count per user.
  const ip = { "cf-connecting-ip": uniqueIp() };
  // 1. Register an OAuth client (the DCR fallback; CIMD needs a public URL).
  const client = await json(
    await SELF.fetch(`${BASE}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...ip },
      body: JSON.stringify({
        client_name: "Test client",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        application_type: "native",
      }),
    }),
  );

  // 2. Start authorization with PKCE, as every MCP client must.
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    scope: "openid profile email offline_access",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "test",
    resource: MCP_URL,
  });
  const authorize = await json(
    await SELF.fetch(`${BASE}/api/auth/oauth2/authorize?${query}`, {
      headers: { Accept: "application/json", ...ip },
      redirect: "manual",
    }),
  );
  const signedQuery = new URL(authorize.url, BASE).search.slice(1);

  // 3. Sign up on the sign-in page, sending the signed query back.
  const signUp = await SELF.fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Origin: BASE, ...ip },
    body: JSON.stringify({ name: "Test User", email, password: "test-password-123", oauth_query: signedQuery }),
  });
  const cookie = (signUp.headers.getSetCookie?.() ?? [])
    .map((c) => c.split(";")[0])
    .join("; ");
  let next = (await json(signUp)).url as string;

  // 4. Consent on the consent page.
  const consentUrl = next;
  if (new URL(next, BASE).pathname === "/consent") {
    next = (
      await json(
        await SELF.fetch(`${BASE}/api/auth/oauth2/consent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", Origin: BASE, Cookie: cookie, ...ip },
          body: JSON.stringify({ accept: true, oauth_query: new URL(next, BASE).search.slice(1) }),
        }),
      )
    ).url;
  }
  const code = new URL(next).searchParams.get("code");
  if (!code) throw new Error(`No authorization code in ${next}`);

  // 5. Exchange the code for tokens.
  const tokens = await json(
    await SELF.fetch(`${BASE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...ip },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: MCP_URL,
      }),
    }),
  );
  const claims = JSON.parse(atob(tokens.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  return { token: tokens.access_token, cookie, userId: claims.sub, consentUrl };
}

/** One raw JSON-RPC POST to /mcp. */
export function postMcp(body: unknown, token?: string): Promise<Response> {
  return SELF.fetch(MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      // Real requests always carry Host, and the MCP handler checks it;
      // SELF.fetch in tests doesn't add one, so set it like a client would.
      Host: new URL(MCP_URL).host,
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });
}

// Stateless Streamable HTTP: each request is one JSON-RPC call. The response
// is either JSON or one SSE "data:" line, so accept both and parse either.
export async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
  const res = await postMcp({ jsonrpc: "2.0", id: 1, method, params }, token);
  const text = await res.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
  const parsed = JSON.parse(dataLine ? dataLine.slice("data: ".length) : text);
  if (parsed.error) throw new Error(`${method} failed (${res.status}): ${parsed.error.message}`);
  return parsed.result;
}
