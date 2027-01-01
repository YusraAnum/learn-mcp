// open_reorder_form: what the order form starts with. It saves nothing: the
// form's button calls create_purchase_order.
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { DATA_NOTICE, quoted } from "../security/text";
import type { TenantContext } from "../tenant/context";
import type { ReorderForm } from "./purchase-orders-output";
import { readBufferDays } from "./shop-settings";
import { amount, dayCount, findProducts, num, productName, today } from "./stock-store";

/** Daily sales are the average of this many days on which the shop recorded sales. */
const SALES_DAYS = 7;

export const reorderFormInput = z.object({
  product: productName,
  days: z.number().int().min(1).max(60).optional().describe("How many days the new stock should last. Only if the user says it, e.g. 14 for 'enough for two weeks'. Left out: the product's delivery time and the shop's spare days."),
});

// A day on which the shop recorded nothing isn't a day without sales, so it isn't counted.
const DAILY_SALES = `
  WITH days AS (
    SELECT DISTINCT happened_on FROM stock_movements
    WHERE org_id = $1 AND kind = 'sold' AND happened_on > $3::date - 30 AND happened_on <= $3::date
    ORDER BY happened_on DESC LIMIT ${SALES_DAYS})
  SELECT m.product_id::float8 AS id, round(-sum(m.quantity) / (SELECT count(*) FROM days), 1)::float8 AS "dailySales"
  FROM stock_movements m JOIN days USING (happened_on)
  WHERE m.org_id = $1 AND m.kind = 'sold' AND m.product_id = ANY($2::bigint[])
  GROUP BY m.product_id`;

/** What each product sells in a day. A product without recorded sales is missing from the answer. */
export async function readDailySales(db: Db, orgId: string, productIds: number[]): Promise<Map<number, number>> {
  const rows = await db.query<{ id: number; dailySales: number }>(DAILY_SALES, [orgId, productIds, today()]);
  return new Map(rows.map((r) => [r.id, r.dailySales]));
}

// Waiting orders count too: they are somebody's plan to buy the same goods.
const ON_ORDER = `
  SELECT coalesce(sum(greatest(i.quantity - coalesce(came.total, 0), 0)), 0)::float8 AS "onOrder"
  FROM purchase_order_items i
  JOIN purchase_orders o ON o.org_id = i.org_id AND o.order_number = i.order_number
  CROSS JOIN LATERAL (SELECT sum(m.quantity) AS total FROM stock_movements m
                      WHERE m.org_id = i.org_id AND m.order_number = i.order_number AND m.product_id = i.product_id) came
  WHERE i.org_id = $1 AND i.product_id = $2 AND o.status IN ('waiting', 'approved', 'partially_received')`;

interface Situation {
  dailySales: number;
  /** How long the new stock should last. */
  days: number;
  stock: number;
  onOrder: number;
  deliveryDays: number;
}
const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * NOTES.md, decisions 15 and 19: the sales of the wanted days
 * minus what will be left when the goods arrive. The only place with this sum.
 *
 * What is left is never below zero. A packet that wasn't there wasn't sold, so
 * it doesn't have to be bought again. The same for a record below zero: nobody
 * knows the real number until the shelf is counted.
 */
export function suggest({ dailySales, days, stock, onOrder, deliveryDays }: Situation) {
  const sold = dailySales * deliveryDays;
  const left = round(Math.max(Math.max(stock, 0) + onOrder - sold, 0));
  const wanted = Math.ceil(round(dailySales * days - left));
  return {
    suggested: wanted > 0 ? wanted : null,
    left,
    // From the shelf alone: what is on order may come too late.
    missed: Math.ceil(round(Math.max(sold - Math.max(stock, 0), 0))),
  };
}

export async function openReorderForm(tenant: TenantContext, { product, days: wantedDays }: z.infer<typeof reorderFormInput>): Promise<ReorderForm> {
  const { orgId } = tenant;
  return forTenant(tenant, async (db) => {
    const [p] = await findProducts(db, orgId, [product]);
    const dailySales = (await readDailySales(db, orgId, [p.id])).get(p.id) ?? null;
    const [{ onOrder }] = await db.query<{ onOrder: number }>(ON_ORDER, [orgId, p.id]);
    const [{ deliveryDays }] = await db.query<{ deliveryDays: number | null }>(
      'SELECT delivery_days AS "deliveryDays" FROM products WHERE org_id = $1 AND product_id = $2', [orgId, p.id]);
    // Until the next delivery can be here, and some days to spare. A fixed number
    // would leave a shop empty whose supplier comes once a week.
    const buffer = await readBufferDays(db, orgId);
    const days = wantedDays ?? (deliveryDays ?? 0) + buffer;
    const split = wantedDays === undefined && deliveryDays !== null ? `: ${dayCount(deliveryDays)} of delivery + ${buffer} spare` : "";
    const suppliers = (await db.query<{ name: string }>("SELECT name FROM suppliers WHERE org_id = $1 ORDER BY lower(name) LIMIT 200", [orgId])).map((s) => s.name);

    const sum = dailySales === null ? null : suggest({ dailySales, days, stock: p.stock, onOrder, deliveryDays: deliveryDays ?? 0 });
    const why = [
      sum === null ? "No suggestion: no sales of this product are recorded yet."
      : sum.suggested === null ? `No suggestion: there is enough for ${dayCount(days)} after a delivery.`
      : `${dayCount(days)} of sales (${num((dailySales ?? 0) * days)}${split}) − ${num(sum.left)} left when the goods arrive.`,
      ...(deliveryDays === null ? ["The delivery time isn't set, so it isn't counted: a manager can set it with the reorder level."] : []),
      ...(p.stock < 0 ? ["The record is below zero, so count the shelf first."] : []),
    ].join(" ");
    const warning = sum === null || sum.missed === 0 ? null
      : `This may run out before the delivery: about ${num(sum.missed)} ${p.unit} of sales could be missed${onOrder > 0 ? ", unless the goods already ordered come first" : ""}.`;
    return { product: p.product, unit: p.unit, stock: p.stock, reorderLevel: p.reorderLevel, dailySales, onOrder, deliveryDays, days, suggested: sum?.suggested ?? null, why, warning, supplier: p.supplier, suppliers };
  });
}

export function reorderFormText(f: ReorderForm): string {
  const suggestion = f.suggested === null ? "" : ` Suggested order: ${amount(f.suggested, f.unit, f.product)}.`;
  return `An order form for ${quoted(f.product)}. The record shows ${num(f.stock)}, and the reorder level is ${num(f.reorderLevel)}.${suggestion} ${f.why}${f.warning === null ? "" : ` ${f.warning}`} Usual supplier: ${f.supplier === null ? "none" : quoted(f.supplier)}. Nothing is saved yet: the user saves on the form, or tells you the quantity and supplier for create_purchase_order.${DATA_NOTICE}`;
}
