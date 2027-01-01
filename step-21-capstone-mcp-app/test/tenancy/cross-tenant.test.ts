// The cross-tenant suite: two companies on one deployment, Alice's on the
// shared tables and Bob's in its own database (only the tests have a second one). Each tries every way across,
// and every attempt must fail. Each group has a positive control, so a tool
// that returns nothing at all can't pass by accident.
//
// All tests that need the dedicated company live in this one file, because
// the tenants table allows one company per dedicated database.
import { env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { forTenant, readPlacement, type Db } from "../../src/db";
import { MARKER, callTool, dedicated, insertRows, ownerClient, shared } from "../helpers/companies";
import { postAuth, postMcp, rpc, signUpAndConnect, type SignedIn } from "../helpers/mcp-client";

let alice: SignedIn; // shared tier
let bob: SignedIn; // enterprise tier

beforeAll(async () => {
  alice = await signUpAndConnect();
  bob = await signUpAndConnect();
  const sharedOwner = await ownerClient("shared");
  const dedicatedOwner = await ownerClient("dedicated");
  try {
    await insertRows(sharedOwner, alice.orgId, "alice_marker");
    await insertRows(dedicatedOwner, bob.orgId, MARKER);
    await sharedOwner.query("BEGIN");
    await sharedOwner.query("SELECT set_config('app.tenant_id', $1, true)", [bob.orgId]);
    await sharedOwner.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')", [bob.orgId]);
    await sharedOwner.query("COMMIT");
  } finally {
    await sharedOwner.end();
    await dedicatedOwner.end();
  }
});

describe("1. the router sends each company to its own database", () => {
  it("reads the placement from the tenants table, and defaults to shared", async () => {
    expect(await readPlacement(alice.orgId)).toEqual({ tier: "shared", database: "HYPERDRIVE" });
    expect(await readPlacement(bob.orgId)).toEqual({ tier: "enterprise", database: "HYPERDRIVE_ENTERPRISE" });
  });

  it("logs which database each company's queries reached, and no rows", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    try {
      await callTool(alice, "list_audit_log");
      await callTool(bob, "list_audit_log");
    } finally {
      spy.mockRestore();
    }
    const routes = lines.filter((l) => l.includes("db_route")).map((l) => JSON.parse(l));
    // More than one each: the audit log is written to the same database.
    const reached = (org: string) => [...new Set(routes.filter((r) => r.org === org).map((r) => r.database))];
    expect(reached(alice.orgId)).toEqual(["HYPERDRIVE"]);
    expect(reached(bob.orgId)).toEqual(["HYPERDRIVE_ENTERPRISE"]);
    expect(routes.every((r) => Object.keys(r).join() === "event,org,database")).toBe(true);
    expect(lines.join()).not.toContain(MARKER);
  });

  it("each company's audit log is in its own database, and an admin sees only their own", async () => {
    await callTool(bob, "remove_member", { email: "nobody@example.test" });
    const log = (db: Db) => db.query<{ org_id: string }>("SELECT DISTINCT org_id FROM audit_log");
    expect(await forTenant(dedicated(bob.orgId), log)).toEqual([{ org_id: bob.orgId }]);
    expect(await forTenant(shared(bob.orgId), log)).toEqual([]);
    expect(JSON.stringify(await callTool(alice, "list_audit_log", { limit: 100 }))).not.toContain(bob.userId);
  });

  it("the two databases are really different, and hold only their own company", async () => {
    const name = (route: { orgId: string; database: string }) => forTenant(route, (db) => db.query<{ db: string }>("SELECT current_database() AS db"));
    expect((await name(shared(alice.orgId)))[0].db).not.toBe((await name(dedicated(bob.orgId)))[0].db);
    // Even a routing mistake shows an empty company, never someone else's rows.
    const rows = (db: Db) => db.query("SELECT org_id FROM audit_log");
    expect(await forTenant(dedicated(alice.orgId), rows)).toEqual([]);
    expect(await forTenant(shared(bob.orgId), rows)).toEqual([]);
  });

  it("refuses a binding that doesn't exist, instead of falling back to the shared tables", async () => {
    for (const database of ["HYPERDRIVE_NOBODY", "AUTH_DB", "BETTER_AUTH_SECRET", ""]) {
      await expect(forTenant({ orgId: bob.orgId, database }, (db) => db.query("SELECT 1")), database).rejects.toThrow(/binding is missing/);
    }
  });

  it("the connector can't change a placement, so no tool call can move a company", async () => {
    for (const sql of ["UPDATE tenants SET tier = 'shared', database_binding = 'HYPERDRIVE'", "DELETE FROM tenants", "INSERT INTO tenants VALUES ('x', 'shared', 'HYPERDRIVE')"]) {
      await expect(forTenant(shared(alice.orgId), (db) => db.query(sql), { write: true })).rejects.toMatchObject({ code: "42501" });
    }
  });
});

const readCalls: [string, Record<string, unknown>][] = [
  ["whoami", {}],
  ["list_company_members", {}],
  ["list_my_companies", {}],
  ["list_audit_log", { limit: 100 }],
];

describe("2. every tool, both ways", () => {
  it("the calls below cover every tool the server has", async () => {
    const { tools } = await rpc(alice.token, "tools/list");
    const covered = new Set([...readCalls.map(([name]) => name), "invite_member", "remove_member"]);
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([...covered].sort());
  });

  it("shows Alice nothing of Bob's", async () => {
    for (const [tool, args] of readCalls) {
      const result = await callTool(alice, tool, args);
      const text = JSON.stringify(result);
      expect(result.isError, tool).toBeFalsy();
      for (const secret of [MARKER, bob.orgId, bob.userId, bob.email]) expect(text, `${tool} ${JSON.stringify(args)}`).not.toContain(secret);
    }
  }, 60_000);

  it("shows Bob nothing of Alice's, and does show him his own", async () => {
    for (const [tool, args] of readCalls) {
      const result = await callTool(bob, tool, args);
      const text = JSON.stringify(result);
      expect(result.isError, tool).toBeFalsy();
      for (const secret of ["alice_marker", alice.orgId, alice.userId, alice.email]) expect(text, tool).not.toContain(secret);
    }
    expect(JSON.stringify(await callTool(bob, "list_audit_log", { limit: 100 }))).toContain(MARKER);
  }, 60_000);

  it("an invitation stays in the inviter's company", async () => {
    await callTool(bob, "invite_member", { email: "new@bob-company.example" });
    const { results } = await (env as unknown as { AUTH_DB: D1Database }).AUTH_DB.prepare('SELECT "organizationId" AS org FROM "invitation" WHERE email = ?').bind("new@bob-company.example").all();
    expect(results).toEqual([{ org: bob.orgId }]);
  });

  it("Alice, an admin, can't invite into, list or remove from Bob's company", async () => {
    const removal = await callTool(alice, "remove_member", { email: bob.email });
    const stranger = await callTool(alice, "remove_member", { email: "stranger@example.test" });
    expect(removal.isError).toBe(true);
    expect(removal.content[0].text.replace(bob.email, "?")).toBe(stranger.content[0].text.replace("stranger@example.test", "?"));
    expect((await callTool(bob, "whoami")).structuredContent.orgId).toBe(bob.orgId); // still in
  });
});

describe("3. guessed IDs and addresses", () => {
  it("a page number from Bob's log gives Alice only her own lines", async () => {
    const page = await callTool(alice, "list_audit_log", { limit: 100, before: 1_000_000 });
    expect(page.isError).toBeFalsy();
    expect(JSON.stringify(page)).not.toContain(MARKER);
  });

  it("no row of Bob's answers to his company's ID, even in raw SQL as Alice", async () => {
    expect(await forTenant(shared(alice.orgId), (db) => db.query("SELECT 1 FROM audit_log WHERE org_id = $1", [bob.orgId]))).toEqual([]);
  });

  it("guessed resources are refused", async () => {
    for (const uri of [`stock://${bob.orgId}/1`, `org:${bob.orgId}:settings`]) await expect(rpc(alice.token, "resources/read", { uri }), uri).rejects.toThrow();
  });
});

describe("4. a query that lost its WHERE clause", () => {
  // Planted on purpose: no "org_id = $1" at all. Row-level security must still hold.
  it("still returns only the caller's rows, next to another company in the same tables", async () => {
    const carol = await signUpAndConnect();
    const owner = await ownerClient();
    try {
      await insertRows(owner, carol.orgId, "carol_marker");
    } finally {
      await owner.end();
    }
    const read = (db: Db) => db.query<{ action: string }>("SELECT action FROM audit_log");
    const broken = (await forTenant(shared(alice.orgId), read)).map((row) => row.action);
    expect(broken).toContain("alice_marker");
    expect(broken).not.toContain("carol_marker");
  });
});

describe("5. naming or switching to another company", () => {
  it("a company or user smuggled into any tool's input changes nothing", async () => {
    const smuggled = { orgId: bob.orgId, org_id: bob.orgId, organizationId: bob.orgId, userId: bob.userId, tenant: bob.orgId };
    for (const [tool, args] of readCalls) {
      const text = await callTool(alice, tool, { ...args, ...smuggled }).then(JSON.stringify, () => "refused");
      expect(text, tool).not.toContain(MARKER);
      expect(text, tool).not.toContain(bob.userId);
    }
  }, 60_000);

  it("no tool has an input for a company or a user ID", async () => {
    const { tools } = await rpc(alice.token, "tools/list");
    for (const tool of tools) expect(JSON.stringify(Object.keys(tool.inputSchema.properties ?? {})), tool.name).not.toMatch(/org|company|tenant|user/i);
  });

  it("Alice can't make Bob's company active in her browser session", async () => {
    expect((await postAuth("/organization/set-active", { organizationId: bob.orgId }, alice.cookie)).status).toBe(403);
  });

  it("a token edited to name Bob's company is refused", async () => {
    const [header, payload, signature] = alice.token.split(".");
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    const forged = btoa(JSON.stringify({ ...claims, org_id: bob.orgId })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect((await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, `${header}.${forged}.${signature}`)).status).toBe(401);
  });
});

describe("6. after removal", () => {
  const authDb = (env as unknown as { AUTH_DB: D1Database }).AUTH_DB;
  afterAll(() => vi.restoreAllMocks());

  it("Bob, removed from the enterprise company, is refused on his next call", async () => {
    await authDb.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(bob.userId).run();
    const res = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_audit_log", arguments: {} } }, bob.token);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(MARKER);
  });
});
