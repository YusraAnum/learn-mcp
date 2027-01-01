// open_reorder_form: what the order form starts with. It saves nothing: the
// form's button calls create_purchase_order.
import { z } from "zod";
import { forTenant } from "../db";
import { DATA_NOTICE, quoted } from "../security/text";
import type { TenantContext } from "../tenant/context";
import type { ReorderForm } from "./purchase-orders-output";
import { amount, findProducts, num, productName, today } from "./stock-store";

/** How many days the stock should last, unless the user says otherwise. */
export const TARGET_DAYS = 3;
/** Daily sales are the average of this many days on which the shop recorded sales. */
const SALES_DAYS = 7;

export const reorderFormInput = z.object({
  product: productName,
  days: z.number().int().min(1).max(60).default(TARGET_DAYS).describe(`How many days the stock should last. Only if the user says it, e.g. 7 for 'enough for a week'. Default ${TARGET_DAYS}.`),
});

// A day on which the shop recorded nothing isn't a day without sales, so it isn't counted.
const DAILY_SALES = `
  WITH days AS (
    SELECT DISTINCT happened_on FROM stock_movements
    WHERE org_id = $1 AND kind = 'sold' AND happened_on > $3::date - 30 AND happened_on <= $3::date
    ORDER BY happened_on DESC LIMIT ${SALES_DAYS})
  SELECT round(-sum(m.quantity) / (SELECT count(*) FROM days), 1)::float8 AS "dailySales"
  FROM stock_movements m JOIN days USING (happened_on)
  WHERE m.org_id = $1 AND m.kind = 'sold' AND m.product_id = $2`;

// Waiting orders count too: they are somebody's plan to buy the same goods.
const ON_ORDER = `
  SELECT coalesce(sum(greatest(i.quantity - coalesce(came.total, 0), 0)), 0)::float8 AS "onOrder"
  FROM purchase_order_items i
  JOIN purchase_orders o ON o.org_id = i.org_id AND o.order_number = i.order_number
  CROSS JOIN LATERAL (SELECT sum(m.quantity) AS total FROM stock_movements m
                      WHERE m.org_id = i.org_id AND m.order_number = i.order_number AND m.product_id = i.product_id) came
  WHERE i.org_id = $1 AND i.product_id = $2 AND o.status IN ('waiting', 'approved', 'partially_received')`;

/**
 * NOTES.md, decision 14: what the target needs, minus what is there and what is
 * already ordered. The only place with this sum. Stock below zero counts as
 * none: nobody knows the real number until the shelf is counted.
 */
export function suggest({ dailySales, days, stock, onOrder }: { dailySales: number | null; days: number; stock: number; onOrder: number }): number | null {
  if (dailySales === null) return null;
  const missing = Math.ceil(Math.round((dailySales * days - Math.max(stock, 0) - onOrder) * 1000) / 1000);
  return missing > 0 ? missing : null;
}

export async function openReorderForm(tenant: TenantContext, { product, days }: z.infer<typeof reorderFormInput>): Promise<ReorderForm> {
  const { orgId } = tenant;
  return forTenant(tenant, async (db) => {
    const [p] = await findProducts(db, orgId, [product]);
    const [{ dailySales }] = await db.query<{ dailySales: number | null }>(DAILY_SALES, [orgId, p.id, today()]);
    const [{ onOrder }] = await db.query<{ onOrder: number }>(ON_ORDER, [orgId, p.id]);
    const suppliers = (await db.query<{ name: string }>("SELECT name FROM suppliers WHERE org_id = $1 ORDER BY lower(name) LIMIT 200", [orgId])).map((s) => s.name);
    const suggested = suggest({ dailySales, days, stock: p.stock, onOrder });
    const count = p.stock < 0 ? " The record is below zero, so count the shelf first." : "";
    const why =
      dailySales === null ? "No suggestion: no sales of this product are recorded yet."
      : suggested === null ? `No suggestion: what is there and already ordered lasts ${days} days.`
      : `Suggested for ${days} days of stock: ${num(dailySales)} × ${days} − ${num(Math.max(p.stock, 0))} in stock${onOrder > 0 ? ` − ${num(onOrder)} already ordered` : ""}.`;
    return { product: p.product, unit: p.unit, stock: p.stock, reorderLevel: p.reorderLevel, dailySales, onOrder, days, suggested, why: why + count, supplier: p.supplier, suppliers };
  });
}

export function reorderFormText(f: ReorderForm): string {
  const suggestion = f.suggested === null ? "" : ` Suggested order: ${amount(f.suggested, f.unit, f.product)}.`;
  return `An order form for ${quoted(f.product)}. The record shows ${num(f.stock)}, and the reorder level is ${num(f.reorderLevel)}.${suggestion} ${f.why} Usual supplier: ${f.supplier === null ? "none" : quoted(f.supplier)}. Nothing is saved yet: the user saves on the form, or tells you the quantity and supplier for create_purchase_order.${DATA_NOTICE}`;
}
