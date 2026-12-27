// The three read-only sales tools, called through the real /mcp endpoint as
// signed-in users. Alice's company gets the sample data (copied with the seed
// script); Bob's company gets none, so every answer he sees must be empty.
import { env } from "cloudflare:test";
import { describe, it, expect, beforeAll } from "vitest";
import { Client } from "pg";
import { seedCompany } from "../scripts/seed-my-company";
import { rpc, signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

const testEnv = env as unknown as { TEST_OWNER_URL: string };

let alice: SignedIn;
let bob: SignedIn;

async function callTool(user: SignedIn, name: string, args: Record<string, unknown> = {}) {
  return rpc(user.token, "tools/call", { name, arguments: args });
}

/** A rejected call: either a JSON-RPC error or a tool result with isError. */
async function expectRejected(user: SignedIn, name: string, args: Record<string, unknown>) {
  const outcome = await callTool(user, name, args).then(
    (result) => result.isError === true,
    () => true,
  );
  expect(outcome).toBe(true);
}

beforeAll(async () => {
  alice = await signUpAndConnect();
  bob = await signUpAndConnect();
  const { orgId } = (await callTool(alice, "whoami")).structuredContent;
  const client = new Client({ connectionString: testEnv.TEST_OWNER_URL });
  client.on("error", () => {});
  await client.connect();
  try {
    await seedCompany(client, orgId);
  } finally {
    await client.end();
  }
});

describe("the sales tools are read-only and take no SQL or company", () => {
  it("lists all three with readOnlyHint and only safe inputs", async () => {
    const { tools } = await rpc(alice.token, "tools/list");
    const expected: Record<string, string[]> = {
      describe_schema: ["table"],
      answer_business_question: ["question", "from", "to", "limit"],
      compare_designs: ["question"],
    };
    for (const [name, inputs] of Object.entries(expected)) {
      const tool = tools.find((t: { name: string }) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.annotations.destructiveHint).toBe(false);
      expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual([...inputs].sort());
    }
  });

  it("refuses a question that isn't in the list, and a backwards date range", async () => {
    await expectRejected(alice, "answer_business_question", { question: "SELECT * FROM customers" });
    await expectRejected(alice, "answer_business_question", { question: "monthly_revenue", from: "2026-12-31", to: "2026-01-01" });
    await expectRejected(alice, "describe_schema", { table: "pg_user" });
  });
});

describe("describe_schema", () => {
  it("shows the keys with the company in them, and the caller's row counts", async () => {
    const { tables } = (await callTool(alice, "describe_schema")).structuredContent;
    const customers = tables.find((t: { name: string }) => t.name === "customers");
    expect(customers.primaryKey).toBe("PRIMARY KEY (org_id, customer_id)");
    expect(customers.unique).toContain("UNIQUE (org_id, email)");
    expect(customers.rows).toBe(13);
    const orders = tables.find((t: { name: string }) => t.name === "orders");
    expect(orders.foreignKeys).toContain("FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)");
  });

  it("counts nothing for a company without sales, even though others have them", async () => {
    const { tables } = (await callTool(bob, "describe_schema", { table: "orders" })).structuredContent;
    expect(tables).toHaveLength(1);
    expect(tables[0].rows).toBe(0);
  });
});

describe("answer_business_question", () => {
  const questions = [
    "monthly_revenue", "top_products", "top_customers", "revenue_by_category", "revenue_by_city",
    "average_order_value", "price_changes", "inactive_customers", "sales_by_weekday", "slow_movers",
  ];

  it("answers all ten questions", async () => {
    for (const question of questions) {
      const result = await callTool(alice, "answer_business_question", { question });
      expect(result.isError, question).toBeFalsy();
      expect(result.structuredContent.rows.length, question).toBeGreaterThan(0);
    }
  }, 20_000); // ten tool calls in a row, each with its own database connection

  it("adds up to the sample sheet's revenue, month by month", async () => {
    const { rows } = (await callTool(alice, "answer_business_question", { question: "monthly_revenue" })).structuredContent;
    expect(rows).toHaveLength(12);
    const total = rows.reduce((sum: number, r: { revenue: number }) => sum + r.revenue, 0);
    expect(Math.round(total * 100) / 100).toBe(30516.4);
  });

  it("uses the date range and the limit as parameters", async () => {
    const q1 = await callTool(alice, "answer_business_question", { question: "monthly_revenue", from: "2026-01-01", to: "2026-03-31" });
    expect(q1.structuredContent.rows.map((r: { month: string }) => r.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
    const top = await callTool(alice, "answer_business_question", { question: "top_products", limit: 3 });
    expect(top.structuredContent.rows).toHaveLength(3);
  });

  it("finds the price rise and the customer who stopped ordering", async () => {
    const prices = (await callTool(alice, "answer_business_question", { question: "price_changes" })).structuredContent.rows;
    expect(prices.map((r: { product: string }) => r.product)).toEqual(["Arabica Coffee Beans 1kg", "Black Tea 500g"]);
    const inactive = (await callTool(alice, "answer_business_question", { question: "inactive_customers" })).structuredContent.rows;
    expect(inactive.map((r: { customer: string }) => r.customer)).toContain("Sunrise Pharmacy Café");
  });

  it("shows Bob nothing from Alice's company or the demo company", async () => {
    for (const question of questions) {
      const result = await callTool(bob, "answer_business_question", { question });
      const rows = result.structuredContent.rows;
      if (question === "average_order_value") expect(rows[0].orders).toBe(0);
      else expect(rows, question).toEqual([]);
    }
    const text = (await callTool(bob, "answer_business_question", { question: "top_customers" })).content[0].text;
    expect(text).toContain("no matching sales");
  }, 20_000);
});

describe("compare_designs", () => {
  it("shows the revenue the flat sheet loses in cells that list several products", async () => {
    const result = (await callTool(alice, "compare_designs", { question: "total_revenue" })).structuredContent;
    expect(result.companyHasData).toBe(true);
    expect(result.differences).toHaveLength(1);
    expect(result.differences[0].normalized).toBe(30516.4);
    expect(result.differences[0].difference).toBeGreaterThan(0);
    expect(result.anomalies.listRows).toBe(3);
    expect(result.anomalies.rowsRepeatingCustomerDetails).toBe(1124);
    expect(result.anomalies.distinctCustomersInSheet).toBe(13);
  });

  it("flags the list cells as labels that aren't real products", async () => {
    const result = (await callTool(alice, "compare_designs", { question: "top_products" })).structuredContent;
    const lists = result.differences.filter((d: { label: string }) => d.label.includes(","));
    expect(lists).toHaveLength(3);
    expect(lists.every((d: { normalized: number | null }) => d.normalized === null)).toBe(true);
  });

  it("tells a company without data that only the flat side has numbers", async () => {
    const result = await callTool(bob, "compare_designs", { question: "revenue_by_category" });
    expect(result.structuredContent.companyHasData).toBe(false);
    expect(result.structuredContent.anomalies.customersInYourCompany).toBe(0);
    expect(result.content[0].text).toContain("no sales in the normalized tables");
  });
});
