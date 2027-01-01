// A small MCP client for the checks against the live server, and the sign-in it needs:
//   npm run login -- alice        opens the server's own sign-in page in your browser
//
// You type the password there yourself: this script never sees it. It asks for
// stock:read only, so nothing run with it can change data, whatever goes wrong.
// The token goes into .env.token-alice-staging, which git ignores, and is never printed.
// It runs out after about an hour: then sign in again.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { environments } from "../environments.ts";

// Staging, unless --production is given: a release is checked there first.
export const ENVIRONMENT = process.argv.includes("--production") ? "production" : "staging";
export const SERVER = environments[ENVIRONMENT].url;
const REDIRECT_PORT = 33418;
const REDIRECT = `http://127.0.0.1:${REDIRECT_PORT}/callback`;
const tokenFile = (who: string) => join(import.meta.dirname, "..", `.env.token-${who}-${ENVIRONMENT}`);

export interface ToolAnswer {
  isError?: boolean;
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

/** One request, as a 2026-07-28 client sends it: no session, no handshake. */
export async function mcp<T>(token: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(`${SERVER}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      // The name of the tool, or the address of the resource: it must match the body.
      ...(typeof (params.name ?? params.uri) === "string" && { "Mcp-Name": String(params.name ?? params.uri) }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-checks", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (response.status === 401) throw new Error("The server didn't accept the token. It may have run out: run npm run login again.");
  const line = text.split("\n").find((l) => l.startsWith("data: "));
  const answer = JSON.parse(line ? line.slice(6) : text) as { result?: T; error?: { message: string } };
  if (answer.error || !answer.result) throw new Error(`${method}: ${answer.error?.message ?? `no result (${response.status})`}`);
  return answer.result;
}

export const callTool = (token: string, name: string, args: Record<string, unknown> = {}) => mcp<ToolAnswer>(token, "tools/call", { name, arguments: args });

/** The token that npm run login saved for this test user. */
export async function savedToken(who: string): Promise<string> {
  const saved = await readFile(tokenFile(who), "utf8").catch(() => {
    throw new Error(`No sign-in for ${who} yet. Run: npm run login -- ${who}`);
  });
  const { server, token, expiresAt } = JSON.parse(saved) as { server: string; token: string; expiresAt: number };
  // A token for one server must never be sent to another.
  if (server !== SERVER) throw new Error(`The saved sign-in is for ${server}, not ${SERVER}. Run: npm run login -- ${who}`);
  if (expiresAt < Date.now() + 60_000) throw new Error(`The sign-in for ${who} has run out. Run: npm run login -- ${who}`);
  return token;
}

async function postJson(path: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${SERVER}/api/auth${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

/** Waits for the browser to come back with the code. A wrong state is someone else's sign-in: refused. */
function waitForCode(state: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", REDIRECT);
      if (url.pathname !== "/callback") return void response.writeHead(404).end();
      const code = url.searchParams.get("code");
      const ok = code !== null && url.searchParams.get("state") === state;
      response.writeHead(ok ? 200 : 400, { "Content-Type": "text/plain" }).end(ok ? "Signed in. You can close this tab." : "Sign-in failed. Start again.");
      server.close();
      clearTimeout(timer);
      if (ok) resolve(code);
      else reject(new Error(`The sign-in was refused (${url.searchParams.get("error") ?? "wrong state"}).`));
    }).listen(REDIRECT_PORT, "127.0.0.1");
    const timer = setTimeout(() => (server.close(), reject(new Error("Nobody signed in within 10 minutes."))), 600_000);
    server.on("error", reject);
  });
}

async function login(who: string): Promise<void> {
  const client = await postJson("/oauth2/register", { client_name: "Stockroom checks (read only)", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", application_type: "native" });
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: String(client.client_id),
    redirect_uri: REDIRECT,
    scope: "openid stock:read",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state,
    resource: `${SERVER}/mcp`,
    prompt: "login", // always ask who, so Bob's sign-in can't quietly be Alice's
  });
  const address = `${SERVER}/api/auth/oauth2/authorize?${query}`;
  const waiting = waitForCode(state);
  console.log(`Sign in as ${who} on this page:\n${address}`);
  if (process.platform === "win32" && !process.argv.includes("--no-open")) spawn("rundll32", ["url.dll,FileProtocolHandler", address], { stdio: "ignore", detached: true }).unref();
  const code = await waiting;
  const response = await fetch(`${SERVER}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: String(client.client_id), code_verifier: verifier, resource: `${SERVER}/mcp` }),
  });
  if (!response.ok) throw new Error(`The token request answered ${response.status}.`);
  const { access_token: token, expires_in: seconds } = (await response.json()) as { access_token: string; expires_in: number };
  await writeFile(tokenFile(who), JSON.stringify({ server: SERVER, token, expiresAt: Date.now() + seconds * 1000 }), { mode: 0o600 });
  const me = await callTool(token, "whoami");
  console.log(`Signed in. ${me.content[0]?.text ?? ""} Saved in .env.token-${who}-${ENVIRONMENT} for ${Math.round(seconds / 60)} minutes.`);
}

if (import.meta.main) {
  const who = process.argv[2] ?? "";
  if (!/^[a-z]{2,20}$/.test(who)) {
    console.error("Say who signs in: npm run login -- alice");
    process.exitCode = 1;
  } else
    login(who).catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "Sign-in failed.");
      process.exitCode = 1;
    });
}
