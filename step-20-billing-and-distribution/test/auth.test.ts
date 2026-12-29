// /mcp requires a valid token; the identity comes from the token (user and
// company) and the member table (role, re-read on every request).
import { SELF, env } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import { BASE, MCP_URL, postMcp, rpc, signUpAndConnect } from "./helpers/mcp-client";

const db = (env as unknown as { AUTH_DB: D1Database }).AUTH_DB;
const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

async function whoami(token: string) {
  const result = await rpc(token, "tools/call", { name: "whoami", arguments: {} });
  return result.structuredContent as { userId: string; orgId: string; role: string };
}

describe("unauthorized requests", () => {
  it("answers 401 with a WWW-Authenticate header pointing at the resource metadata", async () => {
    const res = await postMcp(listTools);
    expect(res.status).toBe(401);
    const challenge = res.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource`);
  });

  it("rejects a token that isn't one of ours", async () => {
    const res = await postMcp(listTools, "not-a-real-token");
    expect(res.status).toBe(401);
  });

  it("rejects a tampered token", async () => {
    const { token } = await signUpAndConnect();
    const [header, payload, signature] = token.split(".");
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    claims.org_id = "someone-elses-company";
    const forged = btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const res = await postMcp(listTools, `${header}.${forged}.${signature}`);
    expect(res.status).toBe(401);
  });

  it("publishes the discovery documents the 401 points to", async () => {
    const resource = await (await SELF.fetch(`${BASE}/.well-known/oauth-protected-resource`)).json<Record<string, any>>();
    expect(resource.resource).toBe(MCP_URL);
    expect(resource.authorization_servers).toEqual([`${BASE}/api/auth`]);

    const server = await (
      await SELF.fetch(`${BASE}/.well-known/oauth-authorization-server/api/auth`)
    ).json<Record<string, any>>();
    expect(server.issuer).toBe(`${BASE}/api/auth`);
    expect(server.client_id_metadata_document_supported).toBe(true);
    expect(server.code_challenge_methods_supported).toContain("S256");
  });
});

describe("identity inside tool handlers", () => {
  it("gives tools the user and company from the token, and the role from the member table", async () => {
    const { token, userId } = await signUpAndConnect();
    const me = await whoami(token);

    expect(me.userId).toBe(userId);
    const row = await db
      .prepare('SELECT "organizationId", role FROM "member" WHERE "userId" = ?')
      .bind(userId)
      .first<{ organizationId: string; role: string }>();
    expect(me.orgId).toBe(row?.organizationId);
    expect(me.role).toBe("admin"); // a new user is admin of their personal company
  });

  it("sees a demotion on the very next call, without a new token", async () => {
    const { token, userId } = await signUpAndConnect();
    expect((await whoami(token)).role).toBe("admin");

    await db.prepare('UPDATE "member" SET role = ? WHERE "userId" = ?').bind("member", userId).run();

    expect((await whoami(token)).role).toBe("member");
  });

  it("refuses a removed member with 403, even with a valid token", async () => {
    const { token, userId } = await signUpAndConnect();
    await db.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(userId).run();

    const res = await postMcp(listTools, token);
    expect(res.status).toBe(403);
    const body = await res.json<{ error: { message: string } }>();
    expect(body.error.message).toMatch(/no longer a member/);
  });

  it("offers no tool that takes a user or company ID as input", async () => {
    const { token } = await signUpAndConnect();
    const { tools } = await rpc(token, "tools/list");
    for (const tool of tools as { name: string; inputSchema: { properties?: Record<string, unknown> } }[]) {
      const fields = Object.keys(tool.inputSchema.properties ?? {}).map((f) => f.toLowerCase());
      expect(fields.filter((f) => /user|org|company|tenant/.test(f)), tool.name).toEqual([]);
    }
  });
});
