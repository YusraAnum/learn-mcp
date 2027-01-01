// Sample data for two made-up shops, so the tools have something to show.
//   npm run db:seed:prod                          both sample shops
//   npm run db:seed:prod -- <company ID> kiryana  the same goods in a company of your own, for a demo
//
// It runs in Node on your machine as the database's owner, never in the Worker.
// - Both shops sell "Sugar 1 kg", on purpose: a leak between them would show.
// - A company that already has products is left alone, so running it twice
//   changes nothing, and it can't touch a real shop's record.
// - Each shop is one transaction: all of it lands, or none of it.
// The numbers are invented. None of them is Moiz's.
import type { Client } from "pg";
import { tenantDatabases, withOwner } from "./tenant-databases.ts";

interface Product {
  name: string;
  unit: string;
  supplier: string;
  reorderLevel: number;
  /** Counted 14 days ago. */
  opening: number;
  /** Sold on each of the last 7 days, the oldest first. */
  sold: number[];
}
interface Shop {
  /** The sample company. It isn't in the sign-in database, so nobody can sign in to it. */
  orgId: string;
  suppliers: Record<string, string>;
  /** How many days a delivery takes in this shop. */
  deliveryDays: number;
  products: Product[];
  /** Older orders, so that the dashboard has something in every part: one that came, and one that is late. */
  past?: { supplier: string; product: string; quantity: number; orderedDaysAgo: number; expectedDaysAgo: number; received: boolean }[];
  /** One order that waits for approval. */
  order: { supplier: string; items: Record<string, number> };
  /** One report that waits for approval. */
  damaged: { product: string; quantity: number; reason: string };
}

export const SHOPS: Record<"kiryana" | "bakery", Shop> = {
  kiryana: {
    orgId: "sample-kiryana",
    deliveryDays: 2,
    suppliers: { "Sample Grocery Traders": "0300 0000001", "Sample Dairy": "0300 0000002", "Sample Snacks": "0300 0000003" },
    products: [
      { name: "Sugar 1 kg", unit: "packets", supplier: "Sample Grocery Traders", reorderLevel: 45, opening: 110, sold: [14, 15, 13, 16, 15, 12, 15] },
      { name: "Ghee 1 kg", unit: "packets", supplier: "Sample Grocery Traders", reorderLevel: 24, opening: 70, sold: [5, 6, 7, 5, 6, 8, 5] },
      { name: "Cooking oil 1 litre", unit: "bottles", supplier: "Sample Grocery Traders", reorderLevel: 30, opening: 75, sold: [9, 8, 10, 7, 9, 11, 10] },
      { name: "Lentils", unit: "kg", supplier: "Sample Grocery Traders", reorderLevel: 10, opening: 40, sold: [2.5, 3, 1.75, 2, 2.25, 3, 2.5] },
      { name: "Milk 1 litre", unit: "packets", supplier: "Sample Dairy", reorderLevel: 20, opening: 80, sold: [12, 10, 11, 13, 12, 10, 12] },
      { name: "Chips", unit: "packets", supplier: "Sample Snacks", reorderLevel: 15, opening: 90, sold: [4, 6, 5, 7, 5, 6, 4] },
    ],
    past: [
      { supplier: "Sample Snacks", product: "Chips", quantity: 24, orderedDaysAgo: 5, expectedDaysAgo: 3, received: true },
      { supplier: "Sample Dairy", product: "Milk 1 litre", quantity: 48, orderedDaysAgo: 3, expectedDaysAgo: 1, received: false },
    ],
    order: { supplier: "Sample Grocery Traders", items: { "Sugar 1 kg": 60, "Cooking oil 1 litre": 40 } },
    damaged: { product: "Ghee 1 kg", quantity: 2, reason: "The packets were torn" },
  },
  bakery: {
    orgId: "sample-bakery",
    deliveryDays: 7,
    suppliers: { "Sample Flour Mill": "0300 0000011", "Sample Sweet Supplies": "0300 0000012" },
    products: [
      { name: "Flour 20 kg", unit: "bags", supplier: "Sample Flour Mill", reorderLevel: 8, opening: 30, sold: [2, 3, 2, 3, 2, 4, 3] },
      { name: "Sugar 1 kg", unit: "packets", supplier: "Sample Sweet Supplies", reorderLevel: 20, opening: 300, sold: [8, 9, 7, 8, 10, 9, 8] },
      { name: "Yeast 500 g", unit: "packets", supplier: "Sample Sweet Supplies", reorderLevel: 5, opening: 12, sold: [1, 1, 2, 1, 1, 2, 1] },
    ],
    order: { supplier: "Sample Flour Mill", items: { "Flour 20 kg": 20 } },
    damaged: { product: "Yeast 500 g", quantity: 1, reason: "It is past its date" },
  },
};

/** Who made these entries. It is no user, so the tools show "a former member". */
const BY = "sample-data";

/** Writes one shop into `orgId`. Returns false if that company already has products. */
export async function seedShop(client: Client, orgId: string, shop: Shop): Promise<boolean> {
  await client.query("BEGIN");
  try {
    // Row-level security is forced, so the seed names its company like the Worker does.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('stock:' || $1, 0))", [orgId]);
    const { rows: existing } = await client.query("SELECT 1 FROM products WHERE org_id = $1 LIMIT 1", [orgId]);
    if (existing.length > 0) {
      await client.query("ROLLBACK");
      return false;
    }
    for (const [name, phone] of Object.entries(shop.suppliers)) await client.query("INSERT INTO suppliers (org_id, name, phone) VALUES ($1, $2, $3)", [orgId, name, phone]);
    for (const p of shop.products) {
      await client.query(
        "INSERT INTO products (org_id, name, unit, reorder_level, delivery_days, supplier_id) SELECT $1, $2, $3, $4, $6, supplier_id FROM suppliers WHERE org_id = $1 AND name = $5",
        [orgId, p.name, p.unit, p.reorderLevel, p.supplier, shop.deliveryDays],
      );
      await client.query(
        "INSERT INTO reorder_changes (org_id, product_id, reorder_level, delivery_days, changed_by) SELECT org_id, product_id, reorder_level, delivery_days, $3 FROM products WHERE org_id = $1 AND name = $2",
        [orgId, p.name, BY],
      );
      const entry = (kind: string, quantity: number, daysAgo: number, reason: string | null) =>
        client.query(
          `INSERT INTO stock_movements (org_id, product_id, kind, quantity, happened_on, reason, entered_by)
           SELECT $1, product_id, $3, $4, (now() AT TIME ZONE 'Asia/Karachi')::date - $5::int, $6, $7 FROM products WHERE org_id = $1 AND name = $2`,
          [orgId, p.name, kind, quantity, daysAgo, reason, BY],
        );
      await entry("count_difference", p.opening, 14, "Opening stock");
      // The last day is yesterday, so today's sales are still to be told.
      for (const [i, sold] of p.sold.entries()) await entry("sold", -sold, p.sold.length - i, null);
    }
    const past = shop.past ?? [];
    for (const [i, o] of past.entries()) {
      await client.query(
        `INSERT INTO purchase_orders (org_id, order_number, supplier_id, status, ordered_on, expected_on, received_on, created_by, decided_by, decided_at)
         SELECT $1, $2, supplier_id, $4, d.today - $5::int, d.today - $6::int, CASE WHEN $4 = 'received' THEN d.today - $6::int END, $7, $7, now() - make_interval(days => $5::int)
         FROM suppliers, (SELECT (now() AT TIME ZONE 'Asia/Karachi')::date AS today) d WHERE org_id = $1 AND name = $3`,
        [orgId, i + 1, o.supplier, o.received ? "received" : "approved", o.orderedDaysAgo, o.expectedDaysAgo, BY],
      );
      await client.query("INSERT INTO purchase_order_items (org_id, order_number, product_id, quantity) SELECT $1, $2, product_id, $4 FROM products WHERE org_id = $1 AND name = $3", [orgId, i + 1, o.product, o.quantity]);
      if (o.received) {
        await client.query(
          `INSERT INTO stock_movements (org_id, product_id, kind, quantity, happened_on, entered_by, order_number)
           SELECT $1, product_id, 'received', $4, (now() AT TIME ZONE 'Asia/Karachi')::date - $5::int, $6, $2 FROM products WHERE org_id = $1 AND name = $3`,
          [orgId, i + 1, o.product, o.quantity, o.expectedDaysAgo, BY],
        );
      }
    }
    const waiting = past.length + 1;
    await client.query(
      `INSERT INTO purchase_orders (org_id, order_number, supplier_id, ordered_on, created_by)
       SELECT $1, $4, supplier_id, (now() AT TIME ZONE 'Asia/Karachi')::date, $3 FROM suppliers WHERE org_id = $1 AND name = $2`,
      [orgId, shop.order.supplier, BY, waiting],
    );
    for (const [product, quantity] of Object.entries(shop.order.items)) {
      await client.query("INSERT INTO purchase_order_items (org_id, order_number, product_id, quantity) SELECT $1, $4, product_id, $3 FROM products WHERE org_id = $1 AND name = $2", [orgId, product, quantity, waiting]);
    }
    await client.query(
      `INSERT INTO stock_requests (org_id, request_number, product_id, kind, quantity, happened_on, reason, requested_by)
       SELECT $1, 1, product_id, 'damaged', $3, (now() AT TIME ZONE 'Asia/Karachi')::date, $4, $5 FROM products WHERE org_id = $1 AND name = $2`,
      [orgId, shop.damaged.product, -shop.damaged.quantity, shop.damaged.reason, BY],
    );
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

async function main([orgId, kind]: string[]): Promise<void> {
  // Better Auth's company IDs are letters and digits. This catches a pasted name.
  if (orgId !== undefined && (!/^[A-Za-z0-9_-]{8,64}$/.test(orgId) || !(kind in SHOPS))) {
    throw new Error("Give nothing, or a company ID and one of: kiryana, bakery.");
  }
  const jobs = orgId === undefined ? Object.values(SHOPS).map((shop) => [shop.orgId, shop] as const) : [[orgId, SHOPS[kind as keyof typeof SHOPS]] as const];
  await withOwner(tenantDatabases(process.env)[0].url, async (client) => {
    for (const [id, shop] of jobs) console.log(`${id}: ${(await seedShop(client, id, shop)) ? `${shop.products.length} products added` : "already has products, so nothing was changed"}`);
  });
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
