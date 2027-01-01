// The sample data, written into the real test Postgres as the owner.
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { seedShop, SHOPS } from "../../scripts/seed-samples";
import { ownerUrl } from "../test-database";

let client: Client;
const org = `seed-${crypto.randomUUID()}`;
beforeAll(async () => {
  client = new Client({ connectionString: ownerUrl() });
  await client.connect();
});
afterAll(() => client.end());

const count = async (orgId: string) => {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const { rows } = await client.query("SELECT (SELECT count(*)::int FROM products) AS products, (SELECT count(*)::int FROM stock_movements) AS entries, (SELECT sum(quantity)::float8 FROM stock_movements m JOIN products p USING (org_id, product_id) WHERE p.name = 'Sugar 1 kg') AS sugar");
  await client.query("COMMIT");
  return rows[0];
};

it("fills a company once, and leaves one that has products alone", async () => {
  expect(await seedShop(client, org, SHOPS.kiryana)).toBe(true);
  expect(await count(org)).toEqual({ products: 6, entries: 49, sugar: 10 });
  expect(await seedShop(client, org, SHOPS.bakery)).toBe(false);
  expect(await count(org)).toEqual({ products: 6, entries: 49, sugar: 10 });
});

it("keeps the two sample shops apart, though both sell sugar", async () => {
  const other = `seed-${crypto.randomUUID()}`;
  await seedShop(client, other, SHOPS.bakery);
  expect(await count(other)).toEqual({ products: 3, entries: 24, sugar: 241 });
  expect((await count(org)).sugar).toBe(10);
});

it("gives the dashboard an order that came and one that is late", async () => {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
  const { rows } = await client.query("SELECT order_number AS order, status, expected_on < (now() AT TIME ZONE 'Asia/Karachi')::date AS due FROM purchase_orders ORDER BY 1");
  const { rows: [{ n }] } = await client.query("SELECT count(*)::int AS n FROM reorder_changes");
  await client.query("COMMIT");
  expect(rows).toEqual([{ order: 1, status: "received", due: true }, { order: 2, status: "approved", due: true }, { order: 3, status: "waiting", due: null }]);
  expect(n).toBe(6);
});
