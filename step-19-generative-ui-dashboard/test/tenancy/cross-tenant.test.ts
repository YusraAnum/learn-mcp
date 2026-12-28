// The cross-tenant suite: two companies on one deployment, Alice's on the
// shared tables and Bob's in its own database. Each tries every way across,
// and every attempt must fail. Each group has a positive control, so a tool
// that returns nothing at all can't pass by accident.
//
// All tests that need the dedicated company live in this one file, because
// the tenants table allows one company per dedicated database.
import { env } from "cloudflare:test";
import type { ReportParams } from "../../src/reports/workflow";
import { APPROVAL_EVENT } from "../../src/reports/workflow";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seedCompany } from "../../scripts/seed-my-company";
import { forTenant, readPlacement, type Db } from "../../src/db";
import { userState } from "../../src/state";
import { QUESTION_NAMES } from "../../src/tools/business-questions";
import { createOrder, createOrderInput } from "../../src/tools/create-order";
import { listOrders, listOrdersInput } from "../../src/tools/orders";
import { BOB_EMAIL, BOB_ORDER, BOB_PRODUCT, MARKER, callTool, dedicated, insertMarkedCompany, ownerClient, shared } from "../helpers/companies";
import { csvOf, DEAD_LETTERS, deliver, heldImport } from "../helpers/imports";
import { modernRpc, postAuth, postMcp, rpc, signUpAndConnect, type SignedIn } from "../helpers/mcp-client";

const kv = (env as unknown as { SETTINGS_CACHE: KVNamespace }).SETTINGS_CACHE;

let alice: SignedIn; // shared tier
let bob: SignedIn; // enterprise tier

beforeAll(async () => {
  alice = await signUpAndConnect();
  bob = await signUpAndConnect();
  const sharedOwner = await ownerClient("shared");
  const dedicatedOwner = await ownerClient("dedicated");
  try {
    await seedCompany(sharedOwner, alice.orgId);
    await insertMarkedCompany(dedicatedOwner, bob.orgId);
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
      await callTool(alice, "list_orders");
      await callTool(bob, "list_orders");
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
    await callTool(bob, "clear_draft");
    const log = (db: Db) => db.query<{ org_id: string }>("SELECT DISTINCT org_id FROM audit_log");
    expect(await forTenant(dedicated(bob.orgId), log)).toEqual([{ org_id: bob.orgId }]);
    expect(await forTenant(shared(bob.orgId), log)).toEqual([]);
    expect(JSON.stringify(await callTool(alice, "list_audit_log", { limit: 100 }))).not.toContain(bob.userId);
  });

  it("the two databases are really different, and hold only their own company", async () => {
    const name = (route: { orgId: string; database: string }) => forTenant(route, (db) => db.query<{ db: string }>("SELECT current_database() AS db"));
    expect((await name(shared(alice.orgId)))[0].db).not.toBe((await name(dedicated(bob.orgId)))[0].db);
    // Even a routing mistake shows an empty company, never someone else's rows.
    const orders = (db: Db) => db.query("SELECT org_id FROM orders");
    expect(await forTenant(dedicated(alice.orgId), orders)).toEqual([]);
    expect(await forTenant(shared(bob.orgId), orders)).toEqual([]);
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
  ["get_company_settings", {}],
  ["describe_schema", {}],
  ...QUESTION_NAMES.map((question): [string, Record<string, unknown>] => ["answer_business_question", { question, limit: 20 }]),
  ...["total_revenue", "monthly_revenue", "top_products", "revenue_by_category", "top_customers"].map((question): [string, Record<string, unknown>] => ["compare_designs", { question }]),
  ["list_orders", { limit: 50 }],
  ["list_orders", { customer: MARKER }],
  ["list_orders", { product: MARKER }],
  ["get_sales_summary", { groupBy: "month", limit: 24 }],
  ["get_sales_summary", { groupBy: "product", limit: 24 }],
  ["get_sales_summary", { groupBy: "customer", limit: 24 }],
  // Bob's order is of June 2026.
  ["show_sales_dashboard", { from: "2026-01-01", to: "2026-12-31", sections: ["kpis", "trend", "products", "customers"] }],
  ["get_sales_forecast", { months: 3 }],
  ["search_sales_policy", { question: `${MARKER} rule` }],
  ["search_sales_policy", { question: "discount for a new customer" }],
  ["find_products", { need: `${MARKER} thing` }],
  ["open_order_form", {}],
  ["view_draft", {}],
  ["list_recent_events", { limit: 50 }],
];

describe("2. every tool, both ways", () => {
  it("the calls below cover every tool the server has", async () => {
    const { tools } = await rpc(alice.token, "tools/list");
    const covered = new Set([...readCalls.map(([name]) => name), "list_audit_log", "create_order", "add_to_draft", "clear_draft", "submit_draft", "update_company_settings", "update_company_playbook", "invite_member", "remove_member", "add_policy_document", "bulk_import_orders", "get_import_status", "start_sales_report", "get_report_status", "approve_report", "generate_sales_report", "continue_or_cancel_report"]);
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([...covered].sort());
  });

  it("shows Alice nothing of Bob's", async () => {
    for (const [tool, args] of readCalls) {
      const result = await callTool(alice, tool, args);
      const text = JSON.stringify(result);
      expect(result.isError, tool).toBeFalsy();
      for (const secret of [MARKER, BOB_EMAIL, bob.orgId, bob.userId, bob.email]) expect(text, `${tool} ${JSON.stringify(args)}`).not.toContain(secret);
    }
  }, 60_000);

  it("shows Bob nothing of Alice's, and does show him his own", async () => {
    const aliceOrder = (await callTool(alice, "list_orders", { limit: 1 })).structuredContent.orders[0];
    for (const [tool, args] of readCalls) {
      const result = await callTool(bob, tool, args);
      const text = JSON.stringify(result);
      expect(result.isError, tool).toBeFalsy();
      for (const secret of [aliceOrder.orderNumber, alice.orgId, alice.userId, alice.email]) expect(text, `${tool} ${JSON.stringify(args)}`).not.toContain(secret);
      // compare_designs reads the shared sample sheet too, whose customers are also Alice's seed.
      if (tool !== "compare_designs") expect(text, tool).not.toContain(aliceOrder.customerEmail);
    }
    const own = (await callTool(bob, "list_orders")).structuredContent;
    expect(own.orders.map((o: { orderNumber: string }) => o.orderNumber)).toEqual([BOB_ORDER]);
    const board = (await callTool(bob, "show_sales_dashboard", { from: "2026-01-01", to: "2026-12-31", sections: ["kpis", "products", "customers"] })).structuredContent;
    expect(board.totals.orders).toBe(1);
    expect(board.products.groups.map((g: { label: string }) => g.label)).toEqual([BOB_PRODUCT]);
    expect(board.customers.groups).toHaveLength(1);
  }, 60_000);

  it("writes stay in the writer's company", async () => {
    // Bob's customer and product don't exist for Alice, and the answer is the same as for nonsense.
    const line = [{ product: "Espresso Blend 1kg", quantity: 1 }];
    const bobs = await callTool(alice, "create_order", { customerEmail: BOB_EMAIL, lines: line });
    const nobody = await callTool(alice, "create_order", { customerEmail: "nobody@nowhere.example", lines: line });
    expect(bobs.isError).toBe(true);
    expect(bobs.content[0].text.replace(BOB_EMAIL, "?")).toBe(nobody.content[0].text.replace("nobody@nowhere.example", "?"));
    // Bob's own order lands in his database only.
    const created = await callTool(bob, "create_order", { customerEmail: BOB_EMAIL, lines: [{ product: BOB_PRODUCT, quantity: 2 }] });
    expect(created.isError, created.content[0].text).toBeFalsy();
    const { orderNumber } = created.structuredContent;
    const find = (db: Db) => db.query("SELECT 1 AS found FROM orders WHERE order_number = $1", [orderNumber]);
    expect(await forTenant(dedicated(bob.orgId), find)).toHaveLength(1);
    expect(await forTenant(shared(bob.orgId), find)).toHaveLength(0);
  });

  it("Alice, an admin, can't invite into, list or remove from Bob's company", async () => {
    const removal = await callTool(alice, "remove_member", { email: bob.email });
    const stranger = await callTool(alice, "remove_member", { email: "stranger@example.test" });
    expect(removal.isError).toBe(true);
    expect(removal.content[0].text.replace(bob.email, "?")).toBe(stranger.content[0].text.replace("stranger@example.test", "?"));
    expect((await callTool(bob, "whoami")).structuredContent.orgId).toBe(bob.orgId); // still in
  });
});

describe("3. guessed IDs, cursors, resources and prompts", () => {
  it("a cursor pointing at Bob's order gives Alice only her own rows", async () => {
    // Bob's order is (2026-06-15, 1). Build the cursor list_orders would have made for it.
    const cursor = btoa(JSON.stringify({ d: "2026-06-16", id: 1, f: JSON.stringify([null, null, null, null]) })).replace(/=+$/, "");
    const page = await callTool(alice, "list_orders", { limit: 50, cursor });
    expect(page.structuredContent.orders.length).toBeGreaterThan(0);
    expect(JSON.stringify(page)).not.toContain(MARKER);
  });

  it("no row of Bob's answers to its ID, even in raw SQL as Alice", async () => {
    const rows = await forTenant(shared(alice.orgId), (db) => db.query("SELECT order_number FROM orders WHERE order_number = $1 OR org_id = $2", [BOB_ORDER, bob.orgId]));
    expect(rows).toEqual([]);
  });

  it("resources: only the screens, the same file for both companies and with no data in it", async () => {
    const { resources } = await rpc(alice.token, "resources/list");
    expect(resources.length).toBeGreaterThan(0);
    for (const { uri } of resources) {
      expect(uri).toMatch(/^ui:\/\/stockroom\//);
      const [forAlice, forBob] = await Promise.all([alice, bob].map((user) => rpc(user.token, "resources/read", { uri })));
      expect(forAlice).toEqual(forBob);
      for (const secret of [alice.orgId, bob.orgId, alice.email, bob.email, BOB_ORDER]) expect(forAlice.contents[0].text).not.toContain(secret);
    }
  });

  it("guessed resources and prompts are refused", async () => {
    for (const uri of [`note://${bob.orgId}/1`, `order://${BOB_ORDER}`, `org:${bob.orgId}:settings`]) {
      await expect(rpc(alice.token, "resources/read", { uri }), uri).rejects.toThrow();
    }
    await expect(rpc(alice.token, "prompts/get", { name: "summarize_notes", arguments: { orgId: bob.orgId } })).rejects.toThrow();
  });
});

describe("3b. skills: each company gets the shared one and its own playbook", () => {
  const REVIEW = "skill://stockroom/monthly-sales-review/SKILL.md";
  const EVENTS = "skill://stockroom/sales-event-response/SKILL.md";
  const PLAYBOOK = "skill://stockroom/company-playbook/SKILL.md";
  const ALICE_STEP = "ALICE-MARKER step";
  /** Everything one user can learn from the skills methods. */
  const everything = async (user: SignedIn) =>
    JSON.stringify([
      await rpc(user.token, "skills/list"),
      ...(await Promise.all([REVIEW, EVENTS, PLAYBOOK].flatMap((uri) => [rpc(user.token, "skills/get", { uri }), rpc(user.token, "resources/read", { uri })]))),
    ]);

  it("before Alice's company has a playbook, she gets a plain 'not served', not Bob's", async () => {
    expect((await rpc(alice.token, "skills/list")).skills.map((s: { uri: string }) => s.uri)).toEqual([REVIEW, EVENTS]);
    await expect(rpc(alice.token, "skills/get", { uri: PLAYBOOK })).rejects.toThrow(/No skill is served/);
    await expect(rpc(alice.token, "resources/read", { uri: PLAYBOOK })).rejects.toThrow();
  });

  it("the same address gives each company only its own, through list, get and read", async () => {
    expect((await callTool(alice, "update_company_playbook", { signOffSteps: [ALICE_STEP] })).isError).toBeFalsy();
    const [forAlice, forBob] = [await everything(alice), await everything(bob)];
    expect(forAlice).toContain(ALICE_STEP);
    expect(forBob).toContain(`${MARKER} step`);
    for (const secret of [MARKER, bob.orgId, bob.email, "77777"]) expect(forAlice).not.toContain(secret);
    for (const secret of [ALICE_STEP, alice.orgId, alice.email]) expect(forBob).not.toContain(secret);
    // The shared skill is the same file for both; the playbook's digest differs.
    const digests = async (user: SignedIn) => (await rpc(user.token, "skills/list")).skills.map((s: { resources: { digest: string }[] }) => s.resources[0].digest);
    const [a, b] = [await digests(alice), await digests(bob)];
    expect(a[0]).toBe(b[0]);
    expect(a[1]).toBe(b[1]);
    expect(a[2]).not.toBe(b[2]);
  });

  it("two companies asking at the same moment never swap answers", async () => {
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => rpc((i % 2 ? alice : bob).token, "resources/read", { uri: PLAYBOOK })));
    answers.forEach((answer, i) => {
      expect(answer.contents[0].text).toContain(i % 2 ? ALICE_STEP : `${MARKER} step`);
      expect(answer.contents[0].text).not.toContain(i % 2 ? MARKER : ALICE_STEP);
    });
  });

  it("guessed skill addresses and a smuggled company are refused or ignored", async () => {
    for (const uri of [`skill://${bob.orgId}/company-playbook/SKILL.md`, `skill://stockroom/${bob.orgId}/company-playbook/SKILL.md`, "skill://stockroom/company-playbook", `${PLAYBOOK}?org=${bob.orgId}`]) {
      await expect(rpc(alice.token, "skills/get", { uri }), uri).rejects.toThrow();
      await expect(rpc(alice.token, "resources/read", { uri }), uri).rejects.toThrow();
    }
    for (const [method, params] of [["skills/list", {}], ["skills/get", { uri: PLAYBOOK }], ["resources/read", { uri: PLAYBOOK }]] as const) {
      expect(JSON.stringify(await rpc(alice.token, method, { ...params, orgId: bob.orgId, org_id: bob.orgId }))).not.toContain(MARKER);
    }
  });
});

describe("3c. draft orders and the rate limit", () => {
  const ALICE_PRODUCT = "Espresso Blend 1kg";

  it("each user sees and submits only their own draft, and Bob's names can't get into Alice's", async () => {
    expect((await callTool(alice, "add_to_draft", { lines: [{ product: ALICE_PRODUCT, quantity: 1 }] })).isError).toBeFalsy();
    expect((await callTool(bob, "add_to_draft", { customerEmail: BOB_EMAIL, lines: [{ product: BOB_PRODUCT, quantity: 2 }] })).isError).toBeFalsy();
    const [forAlice, forBob] = [JSON.stringify(await callTool(alice, "view_draft")), JSON.stringify(await callTool(bob, "view_draft"))];
    expect(forAlice).toContain(ALICE_PRODUCT);
    expect(forAlice).not.toContain(MARKER);
    expect(forBob).toContain(BOB_PRODUCT);
    expect(forBob).not.toContain(ALICE_PRODUCT);

    // Another company's customer or product looks exactly like one that doesn't exist.
    const bobs = await callTool(alice, "add_to_draft", { customerEmail: BOB_EMAIL });
    const nobody = await callTool(alice, "add_to_draft", { customerEmail: "nobody@nowhere.example" });
    expect(bobs.isError).toBe(true);
    expect(bobs.content[0].text.replace(BOB_EMAIL, "?")).toBe(nobody.content[0].text.replace("nobody@nowhere.example", "?"));

    // Bob's order lands in his database only, and Alice's draft is still there.
    const { orderNumber } = (await callTool(bob, "submit_draft")).structuredContent;
    const find = (db: Db) => db.query("SELECT 1 AS found FROM orders WHERE order_number = $1 AND draft_id IS NOT NULL", [orderNumber]);
    expect(await forTenant(dedicated(bob.orgId), find)).toHaveLength(1);
    expect(await forTenant(shared(bob.orgId), find)).toHaveLength(0);
    expect((await callTool(alice, "view_draft")).structuredContent.lines).toHaveLength(1);
  });

  it("the same user ID in two companies gets two objects, with separate drafts and limits", async () => {
    const userId = alice.userId;
    const [inA, inB] = [userState({ orgId: alice.orgId, userId }), userState({ orgId: bob.orgId, userId })];
    expect(inA.id.toString()).not.toBe(inB.id.toString());
    await inA.changeDraft({ lines: [{ product: "only in A", quantity: 1 }], mode: "set" });
    expect(await inB.getDraft()).toBeNull();
    await Promise.all(Array.from({ length: 25 }, () => inB.takeWrite()));
    expect((await inB.takeWrite()).allowed).toBe(false);
    expect((await inA.takeWrite()).allowed).toBe(true);
  });

  it("a company, user or object name smuggled into a draft tool changes nothing of Bob's", async () => {
    await callTool(bob, "add_to_draft", { lines: [{ product: BOB_PRODUCT, quantity: 3 }] });
    const smuggled = { orgId: bob.orgId, userId: bob.userId, name: `org:${bob.orgId}:user:${bob.userId}` };
    for (const tool of ["view_draft", "clear_draft", "submit_draft"]) {
      const text = await callTool(alice, tool, smuggled).then(JSON.stringify, () => "refused");
      expect(text, tool).not.toContain(MARKER);
    }
    expect((await callTool(bob, "view_draft")).structuredContent.lines[0].quantity).toBe(3);
  });
});

describe("3d. bulk imports", () => {
  const imported = (route: { orgId: string; database: string }) => forTenant(route, (db) => db.query("SELECT 1 FROM orders WHERE import_id IS NOT NULL"));

  it("each company's rows land in its own database, and the other's names fail like names that don't exist", async () => {
    const customer = (await callTool(alice, "list_orders", { limit: 1 })).structuredContent.orders[0].customerEmail;
    const csv = csvOf([`2025-03-01,${customer},Espresso Blend 1kg,1,12.50`, `2025-03-02,${BOB_EMAIL},${BOB_PRODUCT},1,77.77`, "2025-03-03,x@nowhere.example,No Such Thing,1,1"]);
    const forAlice = await heldImport(shared(alice.orgId), alice, csv);
    const forBob = await heldImport(dedicated(bob.orgId), bob, csv);
    await deliver([...forAlice.messages, ...forBob.messages]); // both companies in one batch
    expect(await imported(shared(alice.orgId))).toHaveLength(1);
    expect(await imported(dedicated(bob.orgId))).toHaveLength(1);
    expect(await imported(shared(bob.orgId))).toHaveLength(0);
    expect(await imported(dedicated(alice.orgId))).toHaveLength(0);

    const { failures } = (await callTool(alice, "get_import_status")).structuredContent;
    const shape = (reason: string) => reason.replaceAll(/"[^"]*"/g, "?");
    expect(failures.map((f: { rows: number[] }) => f.rows)).toEqual([[3], [4]]);
    expect(shape(failures[0].reason)).toBe(shape(failures[1].reason));

    // Neither can ask about the other's import.
    const bobs = await callTool(alice, "get_import_status", { importId: forBob.importId });
    const nobodys = await callTool(alice, "get_import_status", { importId: crypto.randomUUID() });
    expect(bobs.isError).toBe(true);
    expect(bobs).toEqual(nobodys);
  });

  it("a message can't write into another company's import, whichever ID in it is changed", async () => {
    const row = `2025-04-01,${BOB_EMAIL},${BOB_PRODUCT},9,1.00`;
    const [mine, theirs] = [await heldImport(shared(alice.orgId), alice, csvOf([row])), await heldImport(dedicated(bob.orgId), bob, csvOf([row]))];
    const before = [(await imported(shared(alice.orgId))).length, (await imported(dedicated(bob.orgId))).length];
    const envelope = mine.messages[0].tenant;
    for (const forged of [
      { ...mine.messages[0], importId: theirs.importId }, // Alice's envelope, Bob's import
      { ...theirs.messages[0], tenant: envelope }, // the same, from the other side
      { ...theirs.messages[0], tenant: { ...envelope, orgId: bob.orgId } }, // Alice acting in Bob's company
      { ...mine.messages[0], tenant: { ...envelope, orgId: bob.orgId } },
      { ...theirs.messages[0], tenant: { ...theirs.messages[0].tenant, userId: alice.userId } },
    ]) {
      expect(await deliver([forged])).toEqual([{ done: "ack" }]);
      expect(await deliver([forged], DEAD_LETTERS)).toEqual([{ done: "ack" }]);
    }
    expect([(await imported(shared(alice.orgId))).length, (await imported(dedicated(bob.orgId))).length]).toEqual(before);
    // Nor did any of them refuse or fail Bob's import: it still goes through.
    await deliver(theirs.messages);
    expect((await callTool(bob, "get_import_status", { importId: theirs.importId })).structuredContent).toMatchObject({ state: "finished", rowsDone: 1 });
  });
});

describe("3e. yearly reports", () => {
  const runs = (env as unknown as { SALES_REPORTS: Workflow<ReportParams> }).SALES_REPORTS;
  const reports = (route: { orgId: string; database: string }) => forTenant(route, (db) => db.query<{ id: string; status: string }>("SELECT report_id AS id, status FROM reports WHERE from_date = '2026-01-01'"));
  const status = (user: SignedIn, runId?: string) => callTool(user, "get_report_status", runId ? { runId } : {});
  const until = (user: SignedIn, runId: string, state: string) => vi.waitUntil(async () => (await status(user, runId)).structuredContent.state === state, { timeout: 25_000, interval: 300 });

  it("each company's report is built from its own orders and kept in its own database, and the other can't see or approve it", async () => {
    // Bob's marked order gets a date in the same year.
    const owner = await ownerClient("dedicated");
    try {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [bob.orgId]);
      await owner.query("UPDATE orders SET order_date = '2026-03-01' WHERE order_number = $1", [BOB_ORDER]);
      await owner.query("COMMIT");
    } finally {
      await owner.end();
    }
    const [forAlice, forBob] = (await Promise.all([alice, bob].map((user) => callTool(user, "start_sales_report", { year: 2026 })))).map((r) => r.structuredContent.runId as string);
    await Promise.all([until(alice, forAlice, "waiting_for_approval"), until(bob, forBob, "waiting_for_approval")]);

    expect(JSON.stringify(await status(alice))).not.toContain(MARKER);
    expect(JSON.stringify((await status(bob)).structuredContent.report.topProducts)).toContain(MARKER); // control
    expect((await reports(shared(alice.orgId))).map((r) => r.id)).toEqual([forAlice]);
    expect((await reports(dedicated(bob.orgId))).map((r) => r.id)).toEqual([forBob]);
    expect(await reports(shared(bob.orgId))).toEqual([]);
    expect(await reports(dedicated(alice.orgId))).toEqual([]);

    // Alice is an admin, but not of Bob's company: his run answers like one that doesn't exist.
    for (const tool of ["get_report_status", "approve_report"]) {
      const [his, nobodys] = await Promise.all([forBob, crypto.randomUUID()].map((runId) => callTool(alice, tool, { runId })));
      expect(his.isError, tool).toBe(true);
      expect(his, tool).toEqual(nobodys);
    }

    // Even an approval of hers that reached his run would not publish it.
    await (await runs.get(forBob)).sendEvent({ type: APPROVAL_EVENT, payload: { approver: { orgId: alice.orgId, userId: alice.userId, requestId: crypto.randomUUID() } } });
    await until(bob, forBob, "refused");
    expect((await status(alice, forAlice)).structuredContent.state).toBe("waiting_for_approval");
  });

  it("a task ID from another company is refused by tasks/get, tasks/update and tasks/cancel, and his task goes on", async () => {
    // A third company's admin, so these calls don't use up Alice's allowance of changes a minute.
    const outsider = await signUpAndConnect();
    const range = { from: "2025-01-01", to: "2026-06-30" }; // over a year, so it asks first
    const { result: his } = await modernRpc(bob.token, "tools/call", { name: "generate_sales_report", arguments: range });
    const bobs = async () => (await modernRpc(bob.token, "tasks/get", { taskId: his.taskId })).result;
    await vi.waitUntil(async () => (await bobs()).status === "input_required", { timeout: 25_000, interval: 300 });

    const yes = { inputResponses: { confirm_size: { action: "accept", content: { confirm: true } } } };
    for (const [method, params] of [["tasks/get", {}], ["tasks/update", yes], ["tasks/cancel", {}]] as const) {
      const [refused, nobodys] = await Promise.all([his.taskId, crypto.randomUUID()].map((taskId) => modernRpc(outsider.token, method, { taskId, ...params })));
      expect(refused.error, method).toMatchObject({ code: -32602, message: "Task not found." });
      expect(refused, method).toEqual(nobodys); // no hint that it exists
    }
    for (const decision of ["continue", "cancel"]) {
      expect((await callTool(outsider, "continue_or_cancel_report", { runId: his.taskId, decision })).content[0].text).toMatch(/no report with that run ID/);
    }
    // The control: untouched by all of it, it still asks Bob, and builds on his yes.
    expect((await bobs()).status).toBe("input_required");
    await modernRpc(bob.token, "tasks/update", { taskId: his.taskId, ...yes });
    await vi.waitUntil(async () => (await bobs()).status === "completed", { timeout: 25_000, interval: 300 });
    expect(JSON.stringify((await bobs()).result)).toContain(MARKER);

    // Another company's report for the same dates is its own.
    const { result: hers } = await modernRpc(outsider.token, "tools/call", { name: "generate_sales_report", arguments: range });
    expect(hers.taskId).not.toBe(his.taskId);
  });

  it("a run started with changed IDs can't write a report in the other company", async () => {
    const { id: hisReport } = (await reports(dedicated(bob.orgId)))[0];
    const before = await reports(dedicated(bob.orgId));
    const requestId = crypto.randomUUID();
    for (const tenant of [
      { orgId: bob.orgId, userId: alice.userId, requestId }, // Alice, acting in Bob's company
      { orgId: alice.orgId, userId: alice.userId, requestId }, // her own company, his report
    ]) {
      const run = await runs.create({ params: { tenant, reportId: hisReport } });
      await vi.waitUntil(async () => ["complete", "errored"].includes((await run.status()).status), { timeout: 25_000, interval: 300 });
      expect(await reports(dedicated(bob.orgId))).toEqual(before);
      expect((await reports(shared(alice.orgId))).map((r) => r.id)).not.toContain(hisReport);
    }
  }, 60_000);
});

describe("4. a tool that lost its WHERE clause", () => {
  // The real list_orders and create_order, with every "org_id = $1" filter
  // replaced by something always true. Row-level security must still hold.
  const withoutFilter = (db: Db): Db => ({
    query: (sql, params) => {
      const broken = sql.replaceAll(/\b(?:\w+\.)?org_id = \$1/g, "$1::text IS NOT NULL");
      expect(broken).not.toBe(sql); // the bug really was planted
      return db.query(broken, params);
    },
  });

  it("still returns only the caller's rows, on both tiers", async () => {
    // A third company on the shared tables, next to Alice, with marked rows.
    const carol = await signUpAndConnect();
    const owner = await ownerClient();
    try {
      await insertMarkedCompany(owner, carol.orgId);
    } finally {
      await owner.end();
    }
    const input = listOrdersInput.parse({ limit: 50 });
    const honest = await forTenant(shared(alice.orgId), (db) => listOrders(db, alice.orgId, input));
    const broken = await forTenant(shared(alice.orgId), (db) => listOrders(withoutFilter(db), alice.orgId, input));
    expect(broken).toEqual(honest);
    expect(broken.totalMatching).toBeGreaterThan(0);
    const bobs = await forTenant(dedicated(bob.orgId), (db) => listOrders(withoutFilter(db), bob.orgId, input));
    expect(bobs.orders.every((o) => o.customerEmail === BOB_EMAIL)).toBe(true);

    // Carol's customer is in the same tables; without the filter Alice still can't order for it.
    const order = createOrderInput.parse({ customerEmail: BOB_EMAIL, lines: [{ product: "Espresso Blend 1kg", quantity: 1 }] });
    await expect(forTenant(shared(alice.orgId), (db) => createOrder(withoutFilter(db), { ...alice, requestId: crypto.randomUUID() }, order), { write: true })).rejects.toThrow(/No customer/);
  });
});

describe("5. KV keys", () => {
  it("each company reads and writes only its own entry", async () => {
    await callTool(bob, "get_company_settings");
    await callTool(alice, "update_company_settings", { currency: "GBP" });
    expect((await callTool(alice, "get_company_settings")).structuredContent.currency).toBe("GBP");
    expect((await callTool(bob, "get_company_settings")).structuredContent.currency).toBe("XXX");
    expect((await kv.list()).keys.map((k) => k.name).sort()).toEqual([`org:${alice.orgId}:settings`, `org:${bob.orgId}:settings`].sort());
  });

  it("ignores Bob's settings even if they end up under Alice's key", async () => {
    await kv.put(`org:${alice.orgId}:settings`, (await kv.get(`org:${bob.orgId}:settings`))!);
    expect((await callTool(alice, "get_company_settings")).structuredContent.currency).toBe("GBP");
  });
});

describe("6. naming or switching to another company", () => {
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

describe("7. after removal", () => {
  const authDb = (env as unknown as { AUTH_DB: D1Database }).AUTH_DB;
  afterAll(() => vi.restoreAllMocks());

  it("Bob, removed from the enterprise company, is refused on his next call", async () => {
    await authDb.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(bob.userId).run();
    const res = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_orders", arguments: {} } }, bob.token);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(MARKER);
  });
});
