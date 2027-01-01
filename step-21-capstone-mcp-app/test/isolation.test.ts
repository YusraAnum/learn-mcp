// Each user works in their own company, and only admins can list members.
// That one company's rows never reach another is tested in tenancy/cross-tenant.test.ts.
import { env } from "cloudflare:test";
import { describe, it, expect, beforeAll } from "vitest";
import { rpc, signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

const testEnv = env as unknown as { AUTH_DB: D1Database };

async function callTool(user: SignedIn, name: string, args: Record<string, unknown> = {}) {
  return rpc(user.token, "tools/call", { name, arguments: args });
}

describe("each user is connected to their own company", () => {
  let alice: SignedIn;
  let bob: SignedIn;

  beforeAll(async () => {
    alice = await signUpAndConnect();
    bob = await signUpAndConnect();
  });

  it("gives two new users two different companies, from their tokens", async () => {
    const a = (await callTool(alice, "whoami")).structuredContent;
    const b = (await callTool(bob, "whoami")).structuredContent;
    expect(a.userId).toBe(alice.userId);
    expect(b.userId).toBe(bob.userId);
    expect(a.orgId).not.toBe(b.orgId);
  });

  it("ignores a company ID smuggled into whoami's arguments", async () => {
    const { orgId: bobOrg } = (await callTool(bob, "whoami")).structuredContent;
    const result = await callTool(alice, "whoami", { orgId: bobOrg });
    expect(result.structuredContent?.orgId ?? null).not.toBe(bobOrg);
  });
});

describe("list_company_members is admin-only", () => {
  it("lists the caller's company for an admin", async () => {
    const admin = await signUpAndConnect();
    const result = await callTool(admin, "list_company_members");
    expect(result.isError).toBeFalsy();
    const members = result.structuredContent.members as { userId: string; role: string }[];
    expect(members).toEqual([expect.objectContaining({ userId: admin.userId, role: "admin" })]);
  });

  it("returns a clear 403-style error to a member", async () => {
    const user = await signUpAndConnect();
    await testEnv.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ?').bind("member", user.userId).run();

    const result = await callTool(user, "list_company_members");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^403 Forbidden: .*admin role/);
    expect(result.structuredContent).toBeUndefined();
  });
});
