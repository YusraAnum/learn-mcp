// The normalized design (migrations 0002 to 0004) and the seed script, tested
// in Node against the test Postgres that test/global-setup.ts migrated.
// These tests check the DESIGN across companies (keys, constraints, the demo
// data), so they read as the superuser, which row-level security doesn't
// filter. The seed itself runs as the owner, exactly as npm run db:seed does,
// so it has to set the company for each table it reads and writes.
// Tests that write do so inside a transaction they roll back, or in a company
// of their own that they delete afterwards, so they leave the demo data alone.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { assertOrgId, DEMO_ORG, seedCompany } from "../../scripts/seed-my-company";
import { ownerUrl, superuserUrl } from "../test-database";

let client: Client; // superuser: sees every company
let owner: Client; // the owner role, which forced row-level security binds

beforeAll(async () => {
  client = new Client({ connectionString: superuserUrl() });
  await client.connect();
  owner = new Client({ connectionString: ownerUrl() });
  await owner.connect();
});

afterAll(async () => {
  await client.end();
  await owner.end();
});

async function one<Row>(sql: string, params: unknown[] = []): Promise<Row> {
  return (await client.query(sql, params)).rows[0] as Row;
}

/** Runs `work` in a transaction that is always rolled back. */
async function rolledBack(work: () => Promise<void>): Promise<void> {
  await client.query("BEGIN");
  try {
    await work();
  } finally {
    await client.query("ROLLBACK");
  }
}

describe("1NF: one value per cell", () => {
  it("splits the multi-product cells into one row per product", async () => {
    const { lists } = await one<{ lists: string }>("SELECT count(*) AS lists FROM staging.flat_sales WHERE product_name LIKE '%,%'");
    expect(Number(lists)).toBe(3);
    const { flat, split } = await one<{ flat: string; split: string }>(
      "SELECT (SELECT count(*) FROM staging.flat_sales) AS flat, (SELECT count(*) FROM staging.sales_1nf) AS split",
    );
    // Three rows held 2, 3 and 4 products: 9 lines instead of 3 rows.
    expect(Number(split)).toBe(Number(flat) - 3 + 9);
  });
});

describe("3NF: the demo company holds exactly the sheet", () => {
  it("has one row per customer, product, order and line", async () => {
    const counts = await one<Record<string, string>>(`
      SELECT (SELECT count(*) FROM customers   WHERE org_id = 'demo') AS customers,
             (SELECT count(*) FROM categories  WHERE org_id = 'demo') AS categories,
             (SELECT count(*) FROM products    WHERE org_id = 'demo') AS products,
             (SELECT count(*) FROM orders      WHERE org_id = 'demo') AS orders,
             (SELECT count(*) FROM order_items WHERE org_id = 'demo') AS order_items`);
    expect(Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Number(v)]))).toEqual({
      customers: 13, categories: 7, products: 16, orders: 452, order_items: 1130,
    });
  });

  it("joins back to the 1NF sheet row for row", async () => {
    // Rebuild the flat shape from the normalized tables, compare both ways.
    const rebuilt = `
      SELECT o.order_number, p.name AS product_name, o.order_date, c.name AS customer_name, c.email AS customer_email,
             c.city AS customer_city, cat.name AS product_category, i.unit_price, i.quantity
      FROM order_items i
      JOIN orders o       ON o.org_id = i.org_id AND o.order_id = i.order_id
      JOIN customers c    ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      JOIN products p     ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
      WHERE i.org_id = 'demo'`;
    const sheet = "SELECT order_number, product_name, order_date, customer_name, customer_email, customer_city, product_category, unit_price, quantity FROM staging.sales_1nf";
    const missing = await client.query(`(${sheet}) EXCEPT (${rebuilt})`);
    const extra = await client.query(`(${rebuilt}) EXCEPT (${sheet})`);
    expect(missing.rowCount).toBe(0);
    expect(extra.rowCount).toBe(0);
  });

  it("keeps the price each order paid, not today's list price", async () => {
    const prices = await client.query<{ unit_price: string }>(`
      SELECT DISTINCT i.unit_price FROM order_items i
      JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
      WHERE i.org_id = 'demo' AND p.name = 'Arabica Coffee Beans 1kg' ORDER BY 1`);
    expect(prices.rows.map((r) => r.unit_price)).toEqual(["18.50", "20.00"]);
    const { list_price } = await one<{ list_price: string }>("SELECT list_price FROM products WHERE org_id = 'demo' AND name = 'Arabica Coffee Beans 1kg'");
    expect(list_price).toBe("20.00");
  });
});

describe("the company is part of every key", () => {
  it("refuses an order that points at another company's customer", async () => {
    await rolledBack(async () => {
      const { customer_id } = await one<{ customer_id: string }>("SELECT customer_id FROM customers WHERE org_id = 'demo' LIMIT 1");
      await expect(
        client.query("INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ('other-company', 'X-1', $1, '2026-12-01')", [customer_id]),
      ).rejects.toMatchObject({ code: "23503" }); // foreign_key_violation
    });
  });

  it("allows the same email in two companies, but not twice in one", async () => {
    await rolledBack(async () => {
      await client.query("INSERT INTO customers (org_id, name, email, city) VALUES ('other-company', 'Green Leaf Café', 'orders@greenleafcafe.example', 'Lahore')");
      await expect(
        client.query("INSERT INTO customers (org_id, name, email, city) VALUES ('demo', 'Copy', 'orders@greenleafcafe.example', 'Lahore')"),
      ).rejects.toMatchObject({ code: "23505" }); // unique_violation
    });
  });

  it("refuses a zero quantity, a negative price and an empty company", async () => {
    for (const sql of [
      "UPDATE order_items SET quantity = 0 WHERE org_id = 'demo'",
      "UPDATE products SET list_price = -1 WHERE org_id = 'demo'",
      "INSERT INTO categories (org_id, name) VALUES ('', 'Nothing')",
    ]) {
      await rolledBack(async () => {
        await expect(client.query(sql)).rejects.toMatchObject({ code: "23514" }); // check_violation
      });
    }
  });

  it("refuses to delete a customer who has orders", async () => {
    await rolledBack(async () => {
      await expect(
        client.query("DELETE FROM customers WHERE org_id = 'demo' AND name = 'Sunrise Pharmacy Café'"),
      ).rejects.toMatchObject({ code: "23503" });
    });
  });
});

describe("seed-my-company", () => {
  const orgId = `testorg${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

  afterAll(async () => {
    for (const table of ["order_items", "orders", "products", "customers", "categories"]) {
      await client.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
    }
  });

  it("copies the demo company, and a second run adds nothing", async () => {
    const first = await seedCompany(owner, orgId);
    expect(first).toEqual({ categories: 7, customers: 13, products: 16, orders: 452, order_items: 1130 });
    const second = await seedCompany(owner, orgId);
    expect(Object.values(second).every((n) => n === 0)).toBe(true);
  });

  it("gives the copy the same revenue as the demo", async () => {
    const revenue = await client.query<{ org_id: string; revenue: string }>(
      "SELECT org_id, sum(quantity * unit_price)::text AS revenue FROM order_items WHERE org_id IN ($1, $2) GROUP BY org_id",
      [orgId, DEMO_ORG],
    );
    expect(revenue.rows).toHaveLength(2);
    expect(revenue.rows[0].revenue).toBe(revenue.rows[1].revenue);
  });

  it("refuses the demo company itself and IDs that aren't organization IDs", () => {
    expect(() => assertOrgId("demo")).toThrow(/demo company/);
    expect(() => assertOrgId("My Company")).toThrow(/organization ID/);
    expect(() => assertOrgId(undefined)).toThrow(/organization ID/);
  });
});
