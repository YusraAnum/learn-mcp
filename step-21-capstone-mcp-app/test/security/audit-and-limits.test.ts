// SECURITY.md risks 6, 7 and 8: who did what, secrets that stay secret, and
// limits that hold.
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { forTenant } from "../../src/db";
import { MAX_BODY_BYTES, overRequestLimit, withLimitedBody } from "../../src/security/limits";
import { callOnce, callTool, shared } from "../helpers/companies";
import { MCP_URL, modernRpc, postMcp, rpc, signUpAndConnect, type SignedIn } from "../helpers/mcp-client";

const testEnv = env as unknown as Record<string, string> & { HYPERDRIVE: Hyperdrive };
interface Line {
  action: string;
  outcome: string;
  user: string;
}
const lines = (user: SignedIn) => forTenant(shared(user.orgId), (db) => db.query<Line>("SELECT action, outcome, user_id AS user FROM audit_log ORDER BY entry_id"));
/** Reads are recorded a moment after their answer. */
const eventually = (user: SignedIn, wanted: Partial<Line>) =>
  vi.waitUntil(async () => (await lines(user)).some((l) => Object.entries(wanted).every(([key, value]) => l[key as keyof Line] === value)), { timeout: 5_000, interval: 100 });

let alice: SignedIn;
let bob: SignedIn;
beforeAll(async () => {
  [alice, bob] = [await signUpAndConnect(), await signUpAndConnect()];
});

describe("the audit log", () => {
  it("has a line for a read, a question, a yes, a mistake, a missing role and a missing scope", async () => {
    await callOnce(alice, "whoami");
    await callTool(alice, "invite_member", { email: "invited-person@example.test" });
    // A change is recorded before its answer, so there is nothing to wait for.
    expect((await lines(alice)).filter((l) => l.action === "invite_member").map((l) => l.outcome)).toEqual(["asked", "ok"]);
    await callOnce(alice, "remove_member", { email: "nobody@example.test" });
    await eventually(alice, { action: "whoami", outcome: "ok", user: alice.userId });
    await eventually(alice, { action: "remove_member", outcome: "refused" });

    const reader = await signUpAndConnect(undefined, { asks: "openid stock:read" });
    expect((await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "remove_member", arguments: {} } }, reader.token)).status).toBe(403);
    await eventually(reader, { action: "remove_member", outcome: "no_scope" });

    const member = await signUpAndConnect();
    await (env as unknown as { AUTH_DB: D1Database }).AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ?').bind("member", member.userId).run();
    await callOnce(member, "list_audit_log");
    await eventually(member, { action: "list_audit_log", outcome: "forbidden" });
  });

  it("is shown to an admin, in pages, and only their own company's", async () => {
    const first = (await callOnce(alice, "list_audit_log", { limit: 2 })).structuredContent;
    expect(first.entries).toHaveLength(2);
    const next = (await callOnce(alice, "list_audit_log", { limit: 2, before: first.nextBefore })).structuredContent;
    expect(next.entries[0].at <= first.entries[1].at).toBe(true);
    const all = JSON.stringify((await callOnce(bob, "list_audit_log", { limit: 100 })).structuredContent);
    expect(all).not.toContain(alice.userId);
  });

  it("holds no names, addresses or input", async () => {
    await callOnce(alice, "remove_member", { email: "private-person@example.test" });
    const everything = JSON.stringify(await forTenant(shared(alice.orgId), (db) => db.query("SELECT * FROM audit_log")));
    expect(everything).not.toMatch(/@|private-person|invited-person|Test User/);
  });

  it("can't be changed, emptied or back-dated by the server", async () => {
    for (const sql of ["UPDATE audit_log SET outcome = 'ok'", "DELETE FROM audit_log", "TRUNCATE audit_log", "INSERT INTO audit_log (org_id, user_id, request_id, action, outcome, at) VALUES ('x', 'x', gen_random_uuid(), 'x', 'ok', '2001-01-01')"]) {
      await expect(forTenant(shared(alice.orgId), (db) => db.query(sql), { write: true }), sql).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("can't be written for another company", async () => {
    const insert = "INSERT INTO audit_log (org_id, user_id, request_id, action, outcome) VALUES ($1, 'x', gen_random_uuid(), 'x', 'ok')";
    await expect(forTenant(shared(alice.orgId), (db) => db.query(insert, [bob.orgId]), { write: true })).rejects.toMatchObject({ code: "42501" });
  });
});

describe("secrets", () => {
  it("never appear in logs, answers or errors", async () => {
    const seen: string[] = [];
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...parts) => void seen.push(parts.map(String).join(" "))));
    try {
      const { tools } = await rpc(alice.token, "tools/list");
      for (const { name } of tools) {
        // With nothing given, and with nonsense: errors are where secrets slip out.
        for (const args of [{}, { email: "x", role: "x", action: "x'" }]) seen.push(await (await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, alice.token)).text());
      }
      seen.push(await (await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, `${alice.token}x`)).text());
      seen.push(JSON.stringify(await modernRpc(alice.token, "tools/call", { name: "invite_member", arguments: { email: "asked-person@example.test" } }, { elicitation: {} })));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const everything = seen.join("\n");
    expect(everything).toContain("db_route"); // the spies did see the logs
    // The test database's password is a short word, so look for it as it stands in an address.
    const password = `:${new URL(testEnv.HYPERDRIVE.connectionString).password}@`;
    for (const [what, secret] of Object.entries({ token: alice.token, signing: testEnv.BETTER_AUTH_SECRET, confirmation: testEnv.CONFIRMATION_KEY, password, url: testEnv.HYPERDRIVE.connectionString })) {
      expect(everything.includes(secret), what).toBe(false);
    }
    expect(everything).not.toMatch(/postgres(ql)?:\/\//);
  }, 60_000);
});

describe("limits", () => {
  it("refuses a request that is too large with 413, before anything is done", async () => {
    const res = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "whoami", arguments: { x: "y".repeat(MAX_BODY_BYTES) } } }, alice.token);
    expect(res.status).toBe(413);
  });

  it("counts the bytes itself when no length is given", async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 65_536;
        controller.enqueue(new Uint8Array(65_536));
        if (sent > 50 * 65_536) controller.close();
      },
    });
    const answer = await withLimitedBody(new Request(MCP_URL, { method: "POST", body }));
    expect((answer as Response).status).toBe(413);
    expect(sent).toBeLessThan(20 * 65_536); // it stopped reading
  });

  it("answers 429 once the minute's requests are used up, for that person in that company only", async () => {
    const carol = await signUpAndConnect();
    const claims = { sub: carol.userId, org_id: carol.orgId };
    // The count starts again with every minute of the clock. Near the end of one,
    // wait for the next, or these calls are split over two and none is refused.
    const intoMinute = Date.now() % 60_000;
    if (intoMinute > 35_000) await new Promise((done) => setTimeout(done, 60_000 - intoMinute));
    const answers = await Promise.all(Array.from({ length: 1_005 }, () => overRequestLimit(claims)));
    expect(answers.filter((a) => a === null).length).toBe(1_000); // vitest.config.ts
    const res = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, carol.token);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect((await callOnce(bob, "whoami")).isError).toBeFalsy();
    expect(await overRequestLimit({ ...claims, org_id: bob.orgId })).toBeNull();
  }, 90_000);
});
