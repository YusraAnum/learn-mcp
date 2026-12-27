// The first check after every deploy, without signing in:
//   npm run smoke -- staging      (or production)
//
// It proves that a server built for this address answers there: it names that
// address as its own, turns away a call without a sign-in, and doesn't take a
// made-up token. The pipeline runs it, so a broken deploy stops there.
// It doesn't prove which build is live (npm run live) or that the databases
// answer (npm run tenants, signed in).
import { environments } from "../environments.ts";

const name = process.argv[2];
if (name !== "staging" && name !== "production") {
  console.error("Say which one: npm run smoke -- staging (or production)");
  process.exit(1);
}
const { url } = environments[name];
const failures: string[] = [];

/** Workers need a few seconds to reach every location after a deploy. */
async function answer(path: string, init?: RequestInit): Promise<Response> {
  for (let left = 5; ; left--) {
    const response = await fetch(url + path, { ...init, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (response && response.status !== 404 && response.status < 500) return response;
    if (left === 0) throw new Error(`${path} answered ${response?.status ?? "nothing"}`);
    await new Promise((done) => setTimeout(done, 3_000));
  }
}

function check(what: string, ok: boolean, saw: unknown): void {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}${ok ? "" : ` (saw: ${String(saw)})`}`);
  if (!ok) failures.push(what);
}

const call = (token?: string): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token && { Authorization: `Bearer ${token}` }) },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
});

try {
  const about = (await (await answer("/.well-known/oauth-protected-resource/mcp")).json()) as { resource?: string };
  check("the server names its own address", about.resource === `${url}/mcp`, about.resource);
  const none = await answer("/mcp", call());
  check("a call without a sign-in is turned away", none.status === 401, none.status);
  check("and is told where to sign in", (none.headers.get("WWW-Authenticate") ?? "").includes(url), none.headers.get("WWW-Authenticate"));
  const fake = await answer("/mcp", call("not-a-real-token"));
  check("a made-up token is turned away", fake.status === 401, fake.status);
} catch (error) {
  check("the server answers", false, error instanceof Error ? error.message : error);
}
console.log(failures.length ? `${name}: ${failures.length} failed` : `${name}: all passed`);
if (failures.length) process.exitCode = 1;
