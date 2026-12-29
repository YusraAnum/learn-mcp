// Test helpers: sign a user in through the real OAuth flow (the same steps
// Claude or ChatGPT take), then call /mcp with the token. Everything runs
// inside the Workers runtime against the Worker in src/index.ts.
import { env, SELF } from "cloudflare:test";
import { Client } from "pg";

// Must match BETTER_AUTH_URL, because tokens are issued for this origin's /mcp.
export const BASE = "http://localhost:8787";
export const MCP_URL = `${BASE}/mcp`;
const REDIRECT = "http://127.0.0.1:33418/callback";

export interface SignedIn {
  token: string;
  cookie: string;
  email: string;
  userId: string;
  /** The company in the token. */
  orgId: string;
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

/** Everything a client asks for, unless the test says otherwise. */
const ALL_SCOPES = "openid profile email offline_access sales:read sales:write company:admin";
export interface ConnectOptions {
  /** What the app asks for. */
  asks?: string;
  /** What the user leaves ticked on the consent page. */
  allows?: string;
  name?: string;
  /** "free" leaves the company as a new one is. */
  plan?: "free" | "team";
}

/**
 * Most tests aren't about money and make more calls than the Free plan has, so
 * their companies are on Team. Written as the owner: the Worker has no such way.
 */
async function giveTeamPlan(orgId: string): Promise<void> {
  const client = new Client({ connectionString: (env as unknown as { TEST_OWNER_URL: string }).TEST_OWNER_URL });
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query("INSERT INTO company_billing (org_id, plan, status, stripe_customer_id, stripe_subscription_id) VALUES ($1, 'team', 'active', $2, $3)", [orgId, `cus_${orgId}`, `sub_${orgId}`]);
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}

/** Creates a new user and returns an access token for /mcp. */
export async function signUpAndConnect(email = uniqueEmail("user"), options: ConnectOptions = {}): Promise<SignedIn> {
  // One IP for this user's whole sign-in, so the rate limits count per user.
  const ip = uniqueIp();
  const flow = await startFlow(ip, "", options.asks);
  // Sign up on the sign-in page, sending the signed query back.
  const signUp = await SELF.fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Origin: BASE, "cf-connecting-ip": ip },
    body: JSON.stringify({ name: options.name ?? "Test User", email, password: "test-password-123", oauth_query: new URL(flow.next, BASE).search.slice(1) }),
  });
  const cookie = (signUp.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const user = await finishFlow({ ...flow, next: (await json(signUp)).url }, cookie, email, options.allows);
  if (options.plan !== "free") await giveTeamPlan(user.orgId);
  return user;
}

/**
 * Disconnect and connect again, in the browser the user is still signed in to.
 * `pick` is the company chosen on /select-company; the result says whether that
 * page was shown at all.
 */
export async function reconnect(user: SignedIn, pick?: string): Promise<SignedIn & { pickerShown: boolean }> {
  const flow = await startFlow(uniqueIp(), user.cookie);
  let next = flow.next;
  const pickerShown = new URL(next, BASE).pathname === "/select-company";
  if (pickerShown) {
    if (!pick) throw new Error("The company picker was shown, but the test chose no company.");
    const set = await postAuth("/organization/set-active", { organizationId: pick }, user.cookie, flow.ip);
    if (!set.ok) throw new Error(`set-active refused (${set.status})`);
    next = (await json(await postAuth("/oauth2/continue", { postLogin: true, oauth_query: new URL(next, BASE).search.slice(1) }, user.cookie, flow.ip))).url;
  }
  return { ...(await finishFlow({ ...flow, next }, user.cookie, user.email)), pickerShown };
}

/** A same-origin POST to Better Auth, as one of our own pages makes it. */
export function postAuth(path: string, body: unknown, cookie: string, ip = uniqueIp()): Promise<Response> {
  return SELF.fetch(`${BASE}/api/auth${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Origin: BASE, Cookie: cookie, "cf-connecting-ip": ip },
    body: JSON.stringify(body),
  });
}

interface Flow {
  ip: string;
  clientId: string;
  verifier: string;
  /** Where the server sends the browser next. */
  next: string;
}

async function startFlow(ip: string, cookie: string, asks = ALL_SCOPES): Promise<Flow> {
  // 1. Register an OAuth client (the DCR fallback; CIMD needs a public URL).
  const client = await json(
    await SELF.fetch(`${BASE}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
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
    scope: asks,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "test",
    resource: MCP_URL,
  });
  const authorize = await json(
    await SELF.fetch(`${BASE}/api/auth/oauth2/authorize?${query}`, {
      headers: { Accept: "application/json", Cookie: cookie, "cf-connecting-ip": ip },
      redirect: "manual",
    }),
  );
  return { ip, clientId: client.client_id, verifier, next: authorize.url };
}

async function finishFlow(flow: Flow, cookie: string, email: string, allows?: string): Promise<SignedIn> {
  let next = flow.next;
  // 3. Consent on the consent page.
  const consentUrl = next;
  if (new URL(next, BASE).pathname === "/consent") {
    next = (await json(await postAuth("/oauth2/consent", { accept: true, ...(allows && { scope: allows }), oauth_query: new URL(next, BASE).search.slice(1) }, cookie, flow.ip))).url;
  }
  const code = new URL(next, BASE).searchParams.get("code");
  if (!code) throw new Error(`No authorization code in ${next}`);

  // 4. Exchange the code for tokens.
  const tokens = await json(
    await SELF.fetch(`${BASE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "cf-connecting-ip": flow.ip },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: flow.clientId,
        code_verifier: flow.verifier,
        resource: MCP_URL,
      }),
    }),
  );
  const claims = JSON.parse(atob(tokens.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  return { token: tokens.access_token, cookie, email, userId: claims.sub, orgId: claims.org_id, consentUrl };
}

/** One raw JSON-RPC POST to /mcp. */
export function postMcp(body: unknown, token?: string, headers: Record<string, string> = {}): Promise<Response> {
  return SELF.fetch(MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      // Real requests always carry Host, and the MCP handler checks it;
      // SELF.fetch in tests doesn't add one, so set it like a client would.
      Host: new URL(MCP_URL).host,
      ...(token && { Authorization: `Bearer ${token}` }),
      ...headers,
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

export const TASKS = "io.modelcontextprotocol/tasks";
/** A client that can follow tasks and show a form. */
export const TASK_CLIENT = { extensions: { [TASKS]: {} }, elicitation: { form: {} } };

/** One request as a 2026-07-28 client sends it, with what it declares. Returns the JSON-RPC answer, result or error. */
export async function modernRpc(token: string, method: string, params: Record<string, unknown>, capabilities: Record<string, unknown> = TASK_CLIENT) {
  const name = params.name ?? params.taskId ?? params.uri;
  const res = await SELF.fetch(MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Host: new URL(MCP_URL).host,
      Authorization: `Bearer ${token}`,
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(typeof name === "string" && { "Mcp-Name": name }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": capabilities,
        },
      },
    }),
  });
  const text = await res.text();
  const data = text.split("\n").find((line) => line.startsWith("data: "));
  return { status: res.status, ...JSON.parse(data ? data.slice("data: ".length) : text) };
}

/** The parts of a 2026-07-28 request, for a test that builds one by hand. */
export const MODERN_REQUEST = {
  headers: { "MCP-Protocol-Version": "2026-07-28" },
  meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  },
};
