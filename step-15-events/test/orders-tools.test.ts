// list_orders, get_sales_summary and create_order, called through the real
// /mcp endpoint as signed-in users. Alice's company gets the sample data
// (452 orders); Bob's company gets none.
import { shared } from "./helpers/companies";
import { env } from "cloudflare:test";
import { describe, it, expect, beforeAll } from "vitest";
import { Client } from "pg";
import { seedCompany } from "../scripts/seed-my-company";
import { forTenant, type Db } from "../src/db";
import { createOrder } from "../src/tools/create-order";
import { rpc, signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

const testEnv = env as unknown as { TEST_OWNER_URL: string };

let alice: SignedIn;
let bob: SignedIn;
let aliceOrg: string;

async function callTool(user: SignedIn, name: string, args: Record<string, unknown> = {}) {
  return rpc(user.token, "tools/call", { name, arguments: args });
}

/** A rejected call: either a JSON-RPC (schema) error or a tool result with isError. Returns its text. */
async function rejected(user: SignedIn, name: string, args: Record<string, unknown>): Promise<string> {
  try {
    const result = await callTool(user, name, args);
    expect(result.isError, JSON.stringify(result)).toBe(true);
    return result.content[0].text as string;
  } catch (error) {
    return (error as Error).message;
  }
}

async function orderCount(orgId: string): Promise<number> {
  const rows = await forTenant(shared(orgId), (db) =>
    db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]),
  );
  return rows[0].n;
}

beforeAll(async () => {
  alice = await signUpAndConnect();
  bob = await signUpAndConnect();
  aliceOrg = (await callTool(alice, "whoami")).structuredContent.orgId;
  const client = new Client({ connectionString: testEnv.TEST_OWNER_URL });
  client.on("error", () => {});
  await client.connect();
  try {
    await seedCompany(client, aliceOrg);
  } finally {
    await client.end();
  }
});

describe("the new tools are listed with the right annotations and safe inputs", () => {
  it("marks the list and summary tools read-only, and create_order as a non-destructive write", async () => {
    const { tools } = await rpc(alice.token, "tools/list");
    const byName = (name: string) => tools.find((t: { name: string }) => t.name === name);

    for (const name of ["list_orders", "get_sales_summary"]) {
      expect(byName(name).annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    }
    expect(byName("create_order").annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });

    // No tool takes a company, a user, a price or SQL.
    expect(Object.keys(byName("list_orders").inputSchema.properties).sort()).toEqual(["cursor", "customer", "from", "limit", "product", "to"]);
    expect(Object.keys(byName("get_sales_summary").inputSchema.properties).sort()).toEqual(["from", "groupBy", "limit", "to"]);
    expect(Object.keys(byName("create_order").inputSchema.properties).sort()).toEqual(["customerEmail", "lines", "orderDate"]);
  });
});

describe("list_orders", () => {
  it("returns a small first page, newest first, with a cursor and the total", async () => {
    const result = (await callTool(alice, "list_orders")).structuredContent;
    expect(result.orders).toHaveLength(20);
    expect(result.totalMatching).toBeGreaterThanOrEqual(452);
    expect(result.nextCursor).toEqual(expect.any(String));
    const dates = result.orders.map((o: { orderDate: string }) => o.orderDate);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it("pages through every order exactly once", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let total = 0;
    for (let page = 0; page < 20; page++) {
      const result = (await callTool(alice, "list_orders", { limit: 50, ...(cursor && { cursor }) })).structuredContent;
      total = result.totalMatching;
      seen.push(...result.orders.map((o: { orderNumber: string }) => o.orderNumber));
      cursor = result.nextCursor ?? undefined;
      if (!cursor) break;
    }
    expect(cursor).toBeUndefined();
    expect(seen).toHaveLength(total);
    expect(new Set(seen).size).toBe(total);
  }, 30_000);

  it("filters by customer, product and date range", async () => {
    const byCustomer = (await callTool(alice, "list_orders", { customer: "green leaf", limit: 50 })).structuredContent;
    expect(byCustomer.totalMatching).toBeGreaterThan(0);
    expect(byCustomer.orders.every((o: { customer: string }) => o.customer.toLowerCase().includes("green leaf"))).toBe(true);

    const march = (await callTool(alice, "list_orders", { from: "2026-03-01", to: "2026-03-31", limit: 50 })).structuredContent;
    expect(march.orders.every((o: { orderDate: string }) => o.orderDate.startsWith("2026-03"))).toBe(true);

    const coffee = (await callTool(alice, "list_orders", { product: "arabica" })).structuredContent;
    const all = (await callTool(alice, "list_orders")).structuredContent;
    expect(coffee.totalMatching).toBeGreaterThan(0);
    expect(coffee.totalMatching).toBeLessThan(all.totalMatching);
  });

  it("treats % and _ in a filter as plain text, not wildcards", async () => {
    const result = (await callTool(alice, "list_orders", { customer: "%" })).structuredContent;
    expect(result.totalMatching).toBe(0);
  });

  it("refuses a cursor with other filters, and a made-up cursor, with a message that says what to do", async () => {
    const first = (await callTool(alice, "list_orders", { customer: "green leaf" })).structuredContent;
    expect(await rejected(alice, "list_orders", { cursor: first.nextCursor })).toMatch(/different filters/);
    expect(await rejected(alice, "list_orders", { cursor: "not-a-cursor" })).toMatch(/isn't valid/);
  });

  it("refuses a page over 50 and a backwards date range", async () => {
    await rejected(alice, "list_orders", { limit: 500 });
    await rejected(alice, "list_orders", { from: "2026-12-31", to: "2026-01-01" });
  });

  it("shows a company without orders an empty list", async () => {
    const result = await callTool(bob, "list_orders");
    expect(result.structuredContent).toMatchObject({ orders: [], totalMatching: 0, nextCursor: null });
    expect(result.content[0].text).toContain("No orders match");
  });
});

describe("get_sales_summary", () => {
  it("totals by month, with a grand total that matches the sample sheet", async () => {
    const result = (await callTool(alice, "get_sales_summary", { groupBy: "month", to: "2026-12-31" })).structuredContent;
    expect(result.groups.map((g: { label: string }) => g.label)).toEqual([
      "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
      "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
    ]);
    expect(result.grandTotal.orders).toBe(452);
    expect(result.grandTotal.revenue).toBe(30516.4);
  });

  it("returns the top products up to the limit, and says how many there are", async () => {
    const result = (await callTool(alice, "get_sales_summary", { groupBy: "product", limit: 3, to: "2026-12-31" })).structuredContent;
    expect(result.groups).toHaveLength(3);
    expect(result.totalGroups).toBeGreaterThan(3);
    const revenues = result.groups.map((g: { revenue: number }) => g.revenue);
    expect([...revenues].sort((a, b) => b - a)).toEqual(revenues);
  });

  it("agrees with answer_business_question on revenue by customer", async () => {
    const summary = (await callTool(alice, "get_sales_summary", { groupBy: "customer", limit: 5, to: "2026-12-31" })).structuredContent;
    const top = (await callTool(alice, "answer_business_question", { question: "top_customers", limit: 5, to: "2026-12-31" })).structuredContent;
    expect(summary.groups.map((g: { label: string; revenue: number }) => [g.label, g.revenue])).toEqual(
      top.rows.map((r: { customer: string; revenue: number }) => [r.customer, r.revenue]),
    );
  });

  it("shows a company without sales nothing", async () => {
    const result = await callTool(bob, "get_sales_summary", { groupBy: "product" });
    expect(result.structuredContent.groups).toEqual([]);
    expect(result.structuredContent.grandTotal).toEqual({ orders: 0, units: 0, revenue: 0 });
  });
});

describe("open_order_form", () => {
  it("offers the company's customers and products, starts with what was said, and saves nothing", async () => {
    const before = await orderCount(aliceOrg);
    const draft = { customerEmail: "someone@example.com", orderDate: "2026-12-20", lines: [{ product: "Vanilla Syrup 750ml", quantity: 3 }] };
    const { structuredContent: form } = await callTool(alice, "open_order_form", draft);
    expect(form.draft).toEqual(draft);
    expect(form.customers).toHaveLength(Math.min(form.totalCustomers, 100));
    expect(form.products).toHaveLength(Math.min(form.totalProducts, 100));
    expect(await orderCount(aliceOrg)).toBe(before);

    // What the form offers, create_order accepts, at the price the form showed.
    const [customer] = form.customers;
    const [product] = form.products;
    const { structuredContent: order } = await callTool(alice, "create_order", {
      customerEmail: customer.email,
      orderDate: "2026-12-20",
      lines: [{ product: product.name, quantity: 2 }],
    });
    expect(order.lines[0].unitPrice).toBe(product.listPrice);
    expect(await orderCount(aliceOrg)).toBe(before + 1);
  });

  it("says so when the company has nothing to order yet", async () => {
    const result = await callTool(bob, "open_order_form");
    expect(result.structuredContent).toMatchObject({ customers: [], products: [], draft: { customerEmail: null, orderDate: null, lines: [] } });
    expect(result.content[0].text).toMatch(/nothing to order/);
  });
});

describe("create_order", () => {
  // A customer and two products from the sample data.
  const customerEmail = "someone@example.com"; // only for input the schema rejects
  const lines = [
    { product: "Arabica Coffee Beans 1kg", quantity: 2 },
    { product: "Vanilla Syrup 750ml", quantity: 6 },
  ];

  it("saves the order and its lines, copying today's catalog prices", async () => {
    const sample = (await callTool(alice, "list_orders", { customer: "green leaf", limit: 1 })).structuredContent.orders[0];
    const before = await orderCount(aliceOrg);

    const result = await callTool(alice, "create_order", { customerEmail: sample.customerEmail, lines, orderDate: "2026-12-20" });
    expect(result.isError, result.content?.[0]?.text).toBeFalsy();
    const order = result.structuredContent;
    expect(order.orderNumber).toMatch(/^SO-2026-\d{4}$/);
    expect(order.lines).toHaveLength(2);
    expect(await orderCount(aliceOrg)).toBe(before + 1);

    const prices = await forTenant(shared(aliceOrg), (db) =>
      db.query<{ name: string; list_price: number }>(
        "SELECT name, list_price::float8 AS list_price FROM products WHERE org_id = $1 AND name = ANY($2::text[])",
        [aliceOrg, lines.map((l) => l.product)],
      ),
    );
    for (const line of order.lines) {
      expect(line.unitPrice).toBe(prices.find((p) => p.name === line.product)!.list_price);
    }

    // It shows up in list_orders with its lines and total.
    const listed = (await callTool(alice, "list_orders", { from: "2026-12-20", to: "2026-12-20", customer: sample.customer })).structuredContent.orders;
    expect(listed).toContainEqual(expect.objectContaining({ orderNumber: order.orderNumber, lines: 2, total: order.total }));
  });

  it("numbers orders one after another", async () => {
    const email = (await callTool(alice, "list_orders", { limit: 1 })).structuredContent.orders[0].customerEmail;
    const a = (await callTool(alice, "create_order", { customerEmail: email, lines: [lines[0]] })).structuredContent;
    const b = (await callTool(alice, "create_order", { customerEmail: email, lines: [lines[0]] })).structuredContent;
    expect(Number(b.orderNumber.slice(-4))).toBe(Number(a.orderNumber.slice(-4)) + 1);
  });

  it("saves nothing and says what to check when the customer or a product doesn't exist", async () => {
    const before = await orderCount(aliceOrg);
    expect(await rejected(alice, "create_order", { customerEmail: "nobody@nowhere.example", lines })).toMatch(
      /No customer with the email nobody@nowhere\.example in your company\. Nothing was saved/,
    );
    const email = (await callTool(alice, "list_orders", { limit: 1 })).structuredContent.orders[0].customerEmail;
    expect(await rejected(alice, "create_order", { customerEmail: email, lines: [{ product: "Gold Bars", quantity: 1 }] })).toMatch(
      /No product named "Gold Bars"/,
    );
    expect(await orderCount(aliceOrg)).toBe(before);
  });

  it("refuses bad input before touching the database", async () => {
    const email = customerEmail;
    await rejected(alice, "create_order", { customerEmail: email, lines: [] });
    await rejected(alice, "create_order", { customerEmail: email, lines: [{ product: "Vanilla Syrup 750ml", quantity: 0 }] });
    await rejected(alice, "create_order", { customerEmail: email, lines: [lines[1], { ...lines[1], product: "vanilla syrup 750ml" }] });
    await rejected(alice, "create_order", { customerEmail: "not-an-email", lines });
    await rejected(alice, "create_order", { customerEmail: email, lines, orderDate: "2999-01-01" });
  });

  it("rolls the order back when a line fails, so no order is left without lines", async () => {
    const email = (await callTool(alice, "list_orders", { limit: 1 })).structuredContent.orders[0].customerEmail;
    const before = await orderCount(aliceOrg);
    await expect(
      forTenant(
        shared(aliceOrg),
        (db) => {
          // The real create_order, with the database failing on the lines insert.
          const failing: Db = {
            query: (sql, params) =>
              sql.includes("INSERT INTO order_items") ? Promise.reject(Object.assign(new Error("simulated"), { code: "XX000" })) : db.query(sql, params),
          };
          return createOrder(failing, { orgId: aliceOrg, userId: alice.userId, requestId: crypto.randomUUID() }, { customerEmail: email, lines });
        },
        { write: true },
      ),
    ).rejects.toThrow("simulated");
    expect(await orderCount(aliceOrg)).toBe(before);
  });
});
