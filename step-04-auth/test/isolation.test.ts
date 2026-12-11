// Each user sees only their own notes, and only admins can list members.
import { env } from "cloudflare:test";
import { describe, it, expect, beforeAll } from "vitest";
import { rpc, signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

const testEnv = env as unknown as { AUTH_DB: D1Database; NOTES: KVNamespace };

async function callTool(user: SignedIn, name: string, args: Record<string, unknown> = {}) {
  return rpc(user.token, "tools/call", { name, arguments: args });
}

describe("one user can't reach another user's notes", () => {
  let alice: SignedIn;
  let bob: SignedIn;
  let aliceNoteId = "";

  beforeAll(async () => {
    alice = await signUpAndConnect();
    bob = await signUpAndConnect();
    const created = await callTool(alice, "create_note", { title: "Alice's pricing", body: "Secret margin: 32%." });
    aliceNoteId = created.structuredContent.note.id;
  });

  it("stores the note under Alice's company and user prefix", async () => {
    const { orgId } = (await callTool(alice, "whoami")).structuredContent;
    const key = `org:${orgId}:user:${alice.userId}:note:${aliceNoteId}`;
    expect(await testEnv.NOTES.get(key)).not.toBeNull();
  });

  it("doesn't let Bob read it with get_note, even with the exact ID", async () => {
    const result = await callTool(bob, "get_note", { id: aliceNoteId });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("not found");
  });

  it("doesn't let Bob read it as a note:// resource", async () => {
    await expect(rpc(bob.token, "resources/read", { uri: `note://${aliceNoteId}` })).rejects.toThrow(/not found/);
  });

  it("doesn't show it in Bob's list_notes or resources/list", async () => {
    const list = await callTool(bob, "list_notes", {});
    expect(list.structuredContent.notes.map((n: { id: string }) => n.id)).not.toContain(aliceNoteId);
    const { resources } = await rpc(bob.token, "resources/list");
    expect(resources.map((r: { uri: string }) => r.uri)).not.toContain(`note://${aliceNoteId}`);
  });

  it("doesn't let Bob delete it", async () => {
    const result = await callTool(bob, "delete_note", { id: aliceNoteId });
    expect(result.isError).toBe(true);
    expect((await callTool(alice, "get_note", { id: aliceNoteId })).structuredContent.note.title).toBe("Alice's pricing");
  });

  it("still shows it to Alice", async () => {
    const list = await callTool(alice, "list_notes", {});
    expect(list.structuredContent.notes.map((n: { id: string }) => n.id)).toContain(aliceNoteId);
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
