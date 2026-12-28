// SECURITY.md risks 2 and 3: whose token it is, what it was issued for, and
// what the app that holds it may do.
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { auth } from "../../src/auth/auth";
import { ADMIN, READ, SCOPES, TOOL_SCOPES, WRITE } from "../../src/security/scopes";
import { toAuthInfo, type TenantContext } from "../../src/tenant/context";
import { callOnce } from "../helpers/companies";
import { MCP_URL, modernRpc, postMcp, rpc, signUpAndConnect, type SignedIn } from "../helpers/mcp-client";

const { AUTH_DB } = env as unknown as { AUTH_DB: D1Database };
const call = (name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
const claimsOf = (token: string) => JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
/** A token with a real signature of this server: only its content is wrong. */
const signed = async (claims: Record<string, unknown>) => (await auth.api.signJWT({ body: { payload: claims } })).token;

let user: SignedIn;
let claims: Record<string, unknown>;
beforeAll(async () => {
  user = await signUpAndConnect();
  claims = claimsOf(user.token);
});

describe("issuer, audience and expiry, each with a valid signature", () => {
  const hour = 3600;
  const now = () => Math.floor(Date.now() / 1000);

  it("accepts the same claims signed again, so the refusals below are about the claim", async () => {
    expect((await postMcp(call("whoami"), await signed(claims))).status).toBe(200);
  });

  it.each([
    ["for another server", () => ({ aud: "https://other-server.example/mcp" })],
    ["for this server's step 15 neighbour", () => ({ aud: MCP_URL.replace("8787", "8788") })],
    ["from another issuer", () => ({ iss: "https://evil.example/api/auth" })],
    ["that has expired", () => ({ iat: now() - 2 * hour, exp: now() - hour })],
  ])("refuses a token %s with 401 and says where to sign in", async (_, wrong) => {
    const res = await postMcp(call("whoami"), await signed({ ...claims, ...wrong() }));
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
    expect(await res.text()).not.toContain(user.orgId);
  });

  it("refuses a token with no person or no company with 403", async () => {
    const { org_id: _, ...noCompany } = claims;
    expect((await postMcp(call("whoami"), await signed(noCompany))).status).toBe(403);
  });
});

describe("the token goes no further than the check", () => {
  it("isn't in what the tools get", () => {
    const info = toAuthInfo(claims, { orgId: "a", userId: "b" } as TenantContext);
    expect(info.token).toBe("");
    expect(JSON.stringify(info)).not.toContain(user.token);
  });
});

describe("scopes", () => {
  it("names them in the 401 and in the metadata, so an app knows what to ask for", async () => {
    const challenge = (await postMcp(call("whoami"))).headers.get("WWW-Authenticate")!;
    for (const scope of SCOPES) expect(challenge).toContain(scope);
    const metadata = await (await fetchMetadata()).json<{ scopes_supported: string[] }>();
    expect(metadata.scopes_supported).toEqual(expect.arrayContaining(SCOPES));
  });

  it("gives every tool exactly one, and none is forgotten", async () => {
    const { tools } = await rpc(user.token, "tools/list");
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual(Object.keys(TOOL_SCOPES).sort());
  });

  it("a tool that can change something never needs only sales:read", async () => {
    const { tools } = await rpc(user.token, "tools/list");
    for (const tool of tools) if (!tool.annotations.readOnlyHint) expect(TOOL_SCOPES[tool.name], tool.name).not.toBe(READ);
  });

  it("an admin's app with only sales:read reads, and gets 403 naming the scope for everything else", async () => {
    const reader = await signUpAndConnect(undefined, { asks: `openid offline_access ${READ}` });
    expect((await callOnce(reader, "whoami")).structuredContent.role).toBe("admin"); // the role would be enough
    for (const [tool, scope] of Object.entries(TOOL_SCOPES).filter(([, needed]) => needed !== READ)) {
      const res = await postMcp(call(tool), reader.token);
      expect(res.status, tool).toBe(403);
      const challenge = res.headers.get("WWW-Authenticate")!;
      expect(challenge, tool).toContain('error="insufficient_scope"');
      expect(challenge, tool).toContain(`scope="${scope}"`);
    }
  }, 60_000);

  it("the same for a 2026-07-28 client, and for the task methods that change something", async () => {
    const reader = await signUpAndConnect(undefined, { asks: `openid ${READ}` });
    expect((await modernRpc(reader.token, "tools/call", { name: "clear_draft", arguments: {} })).status).toBe(403);
    const answer = await modernRpc(reader.token, "tasks/cancel", { taskId: crypto.randomUUID() });
    expect(answer.error.message).toContain(WRITE);
  });

  it("a user can give an app less than it asks for", async () => {
    const careful = await signUpAndConnect(undefined, { allows: `openid offline_access ${READ} ${WRITE}` });
    expect(claimsOf(careful.token).scope).not.toContain(ADMIN);
    expect((await postMcp(call("list_company_members"), careful.token)).status).toBe(403);
    expect((await callOnce(careful, "clear_draft")).isError).toBeFalsy();
  });

  it("a token without sales:read gets nothing at all", async () => {
    const res = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, await signed({ ...claims, scope: "openid profile" }));
    expect(res.status).toBe(403);
  });

  it("company:admin gives a member no admin rights: the role in the database still decides", async () => {
    const member = await signUpAndConnect();
    await AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ?').bind("member", member.userId).run();
    expect(claimsOf(member.token).scope).toContain(ADMIN);
    for (const tool of ["list_company_members", "list_audit_log"]) {
      const answer = await callOnce(member, tool);
      expect(answer.isError, tool).toBe(true);
      expect(answer.content[0].text).toMatch(/^403 Forbidden/);
    }
  });
});

async function fetchMetadata(): Promise<Response> {
  const { SELF } = await import("cloudflare:test");
  const url = (await postMcp(call("whoami"))).headers.get("WWW-Authenticate")!.match(/resource_metadata="([^"]+)"/)![1];
  return SELF.fetch(url);
}
