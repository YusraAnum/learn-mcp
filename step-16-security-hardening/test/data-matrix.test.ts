// The data matrix (book lesson 19.12): act as one company against every
// business table and every tool, and find NOTHING of another company's.
// Each group also has a positive control (Alice does see her own data), so a
// tool that returns nothing at all can't pass by accident.
//
// What it catches: a missing or weak policy (a WITH CHECK of true), a table
// without forced RLS, a query that runs outside forTenant, a company that
// outlives its transaction, a "not found" that differs for another company's
// row, and rows in the logs.
// What it can't catch: a tool query with no org_id filter. Row-level security
// still hides Bob's rows from it, so the answer is right and the matrix
// passes. test/query-check.test.ts catches that one.
import { env } from "cloudflare:test";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Client } from "pg";
import { forTenant } from "../src/db";
import { BUSINESS_TABLES } from "../scripts/role-checks";
import { QUESTION_NAMES } from "../src/tools/business-questions";
import { BOB_EMAIL, BOB_ORDER, BOB_PRODUCT, MARKER, callTool, ownerClient, setUpTwoCompanies, shared, type TwoCompanies } from "./helpers/companies";

const testEnv = env as unknown as { HYPERDRIVE: Hyperdrive };

let c: TwoCompanies;

beforeAll(async () => {
  c = await setUpTwoCompanies();
});

/** A connector connection with NO company set: what a query outside forTenant gets. */
async function bareConnector(): Promise<Client> {
  const client = new Client({ connectionString: testEnv.HYPERDRIVE.connectionString });
  client.on("error", () => {});
  await client.connect();
  return client;
}

describe("1. every table, as each company, through the connector", () => {
  for (const table of BUSINESS_TABLES) {
    it(`${table}: Alice sees only Alice's rows, Bob only Bob's, with no WHERE clause at all`, async () => {
      const sql = `SELECT org_id, count(*)::int AS n FROM ${table} GROUP BY org_id`;
      const asAlice = await forTenant(shared(c.aliceOrg), (db) => db.query<{ org_id: string; n: number }>(sql));
      const asBob = await forTenant(shared(c.bobOrg), (db) => db.query<{ org_id: string; n: number }>(sql));
      expect(asAlice.map((r) => r.org_id)).toEqual([c.aliceOrg]);
      expect(asAlice[0].n).toBeGreaterThan(0); // positive control
      expect(asBob.map((r) => r.org_id)).toEqual([c.bobOrg]);
      // His own calls add lines to the audit log.
      if (table !== "audit_log") expect(asBob[0].n).toBe(1);
    });
  }
});

describe("2. no company set: no rows, no writes", () => {
  let client: Client;
  beforeAll(async () => {
    client = await bareConnector();
  });
  afterAll(async () => {
    await client.end();
  });

  for (const table of BUSINESS_TABLES) {
    it(`${table}: a connection that never set a company sees nothing`, async () => {
      const { rows } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows[0].n).toBe(0);
    });
  }

  it("refuses an insert with no company set", async () => {
    await expect(
      client.query("INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, 'X-NOCOMPANY', 1, '2026-01-01')", [c.aliceOrg]),
    ).rejects.toMatchObject({ code: "42501" }); // new row violates row-level security policy
  });

  it("forgets the company at COMMIT, so the next use of the same connection sees nothing", async () => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [c.aliceOrg]);
    const inside = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM orders");
    await client.query("COMMIT");
    const after = await client.query<{ n: number; tenant: string | null }>(
      "SELECT count(*)::int AS n, current_setting('app.tenant_id', true) AS tenant FROM orders",
    );
    expect(inside.rows[0].n).toBeGreaterThan(0);
    expect(after.rows[0].n).toBe(0);
    expect(after.rows[0].tenant || null).toBeNull(); // '' or NULL: no company
  });
});

describe("3. writes for another company are refused", () => {
  it("refuses Alice's transaction writing an order or a line for Bob's company", async () => {
    await expect(
      forTenant(
        shared(c.aliceOrg),
        (db) => db.query("INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, 'X-CROSS', 1, '2026-01-01')", [c.bobOrg]),
        { write: true },
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      forTenant(
        shared(c.aliceOrg),
        (db) => db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 1, 1)", [c.bobOrg]),
        { write: true },
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("binds the owner too (FORCE): as Alice it sees, changes and deletes none of Bob's rows", async () => {
    const owner = await ownerClient();
    try {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [c.aliceOrg]);
      const seen = await owner.query("SELECT 1 FROM orders WHERE org_id = $1", [c.bobOrg]);
      const updated = await owner.query("UPDATE orders SET order_date = order_date WHERE org_id = $1", [c.bobOrg]);
      const deleted = await owner.query("DELETE FROM order_items WHERE org_id = $1", [c.bobOrg]);
      await expect(owner.query("INSERT INTO categories (org_id, name) VALUES ($1, 'X')", [c.bobOrg])).rejects.toMatchObject({ code: "42501" });
      await owner.query("ROLLBACK");
      expect([seen.rowCount, updated.rowCount, deleted.rowCount]).toEqual([0, 0, 0]);
    } finally {
      await owner.query("ROLLBACK").catch(() => {});
      await owner.end();
    }
  });
});

describe("4. many companies through the same pool, at once", () => {
  it("never shows a transaction another company's rows (40 transactions, interleaved)", async () => {
    const runs = Array.from({ length: 40 }, (_, i) => (i % 2 ? c.bobOrg : c.aliceOrg));
    const results = await Promise.all(
      runs.map((orgId) =>
        forTenant(shared(orgId), (db) => db.query<{ org_id: string }>("SELECT DISTINCT org_id FROM orders")).then((rows) => ({ orgId, rows })),
      ),
    );
    for (const { orgId, rows } of results) expect(rows.map((r) => r.org_id)).toEqual([orgId]);
  });
});

describe("5. every tool, as Alice, finds nothing of Bob's", () => {
  const logs: string[] = [];

  beforeAll(() => {
    for (const level of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map(String).join(" "));
      });
    }
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });

  /** Every call Alice can make that reads data, with the inputs that matter. */
  const readCalls: [string, Record<string, unknown>][] = [
    ["describe_schema", {}],
    ...QUESTION_NAMES.map((question): [string, Record<string, unknown>] => ["answer_business_question", { question, limit: 20 }]),
    ...["total_revenue", "monthly_revenue", "top_products", "revenue_by_category", "top_customers"].map(
      (question): [string, Record<string, unknown>] => ["compare_designs", { question }],
    ),
    ["list_orders", { limit: 50 }],
    ["list_orders", { customer: MARKER }],
    ["list_orders", { product: MARKER }],
    ["list_orders", { from: "2026-06-15", to: "2026-06-15" }],
    ["get_sales_summary", { groupBy: "month", limit: 24 }],
    ["get_sales_summary", { groupBy: "product", limit: 24 }],
    ["get_sales_summary", { groupBy: "customer", limit: 24 }],
    ["search_sales_policy", { question: `${MARKER} rule` }],
    ["search_sales_policy", { question: "discount for a new customer" }],
    ["find_products", { need: `${MARKER} thing` }],
    ["open_order_form", {}],
  ];

  it("returns none of Bob's rows from any read tool or input", async () => {
    for (const [tool, args] of readCalls) {
      const result = await callTool(c.alice, tool, args);
      const text = JSON.stringify(result);
      expect(result.isError, `${tool} ${JSON.stringify(args)}`).toBeFalsy();
      expect(text, `${tool} ${JSON.stringify(args)}`).not.toContain(MARKER);
      expect(text).not.toContain(c.bobOrg);
      expect(text).not.toContain(BOB_EMAIL);
    }
  }, 60_000);

  it("positive control: Alice does see her own data in every kind of tool", async () => {
    expect((await callTool(c.alice, "list_orders")).structuredContent.totalMatching).toBeGreaterThan(0);
    expect((await callTool(c.alice, "get_sales_summary", { groupBy: "product" })).structuredContent.grandTotal.orders).toBeGreaterThan(0);
    expect((await callTool(c.alice, "answer_business_question", { question: "top_customers" })).structuredContent.rows.length).toBeGreaterThan(0);
    const orders = (await callTool(c.alice, "describe_schema", { table: "orders" })).structuredContent.tables[0];
    expect(orders.rows).toBeGreaterThan(0);
  });

  it("shows Bob exactly his own one order, and nothing of Alice's", async () => {
    const listed = (await callTool(c.bob, "list_orders")).structuredContent;
    expect(listed.orders.map((o: { orderNumber: string }) => o.orderNumber)).toEqual([BOB_ORDER]);
    const products = (await callTool(c.bob, "get_sales_summary", { groupBy: "product" })).structuredContent.groups;
    expect(products.map((g: { label: string }) => g.label)).toEqual([BOB_PRODUCT]);
    const schema = (await callTool(c.bob, "describe_schema", { table: "customers" })).structuredContent.tables[0];
    expect(schema.rows).toBe(1);
  });

  it("gives the same 'not found' for Bob's customer as for one that doesn't exist", async () => {
    const lines = [{ product: "Espresso Blend 1kg", quantity: 1 }];
    const bobs = await callTool(c.alice, "create_order", { customerEmail: BOB_EMAIL, lines });
    const nobody = await callTool(c.alice, "create_order", { customerEmail: "nobody-at-all@nowhere.example", lines });
    expect(bobs.isError).toBe(true);
    expect(bobs.content[0].text.replace(BOB_EMAIL, "<email>")).toBe(nobody.content[0].text.replace("nobody-at-all@nowhere.example", "<email>"));
  });

  it("gives the same 'not found' for Bob's product as for one that doesn't exist", async () => {
    const email = (await callTool(c.alice, "list_orders", { limit: 1 })).structuredContent.orders[0].customerEmail;
    const bobs = await callTool(c.alice, "create_order", { customerEmail: email, lines: [{ product: BOB_PRODUCT, quantity: 1 }] });
    const nothing = await callTool(c.alice, "create_order", { customerEmail: email, lines: [{ product: "No Such Thing", quantity: 1 }] });
    expect(bobs.isError).toBe(true);
    expect(bobs.content[0].text.replace(BOB_PRODUCT, "<product>")).toBe(nothing.content[0].text.replace("No Such Thing", "<product>"));
  });

  it("writes Alice's new order into Alice's company only", async () => {
    const email = (await callTool(c.alice, "list_orders", { limit: 1 })).structuredContent.orders[0].customerEmail;
    const created = await callTool(c.alice, "create_order", { customerEmail: email, lines: [{ product: "Espresso Blend 1kg", quantity: 1 }] });
    expect(created.isError).toBeFalsy();
    const bobsOrders = (await callTool(c.bob, "list_orders")).structuredContent.orders;
    expect(bobsOrders.map((o: { orderNumber: string }) => o.orderNumber)).toEqual([BOB_ORDER]);
  });

  it("logged no rows: no names, emails, order numbers or company data from the calls above", () => {
    const all = logs.join("\n");
    // Control: the spy really caught the Worker's logs (the two refused orders above).
    expect(all).toContain('"event":"tool_rejected"');
    expect(all).not.toContain(MARKER);
    expect(all).not.toContain(BOB_EMAIL);
    expect(all).not.toMatch(/@/); // no email at all
    expect(all).not.toMatch(/SO-\d{4}-\d{4}/); // no order numbers
    expect(all).not.toMatch(/Café|Espresso|Arabica/); // no customer or product names
  });
});
