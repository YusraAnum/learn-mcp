// show_week_dashboard: how the shop's week was, in quantities (NOTES.md,
// decision 17). The app holds no prices, so nothing here is about money, and
// packets, bottles and kilos are never added together.
import { z } from "zod";
import { forTenant } from "../db";
import { DATA_NOTICE, quoted } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { readOpenOrders } from "./purchase-orders";
import { listRequests, listStock, stockListInput } from "./stock";
import { amount, num, ORDERED_RULE, orderedWords, STOCK, today } from "./stock-store";
import type { Week } from "./week-output";

/** The longest list in any part. */
const MOST = 20;

export const weekInput = z.object({});

// $2 is today. This week is today and the 6 days before it.
const SALES = `
  SELECT s.product, s.unit, s.stock, w.now::float8 AS quantity, w.before::float8 AS before, count(*) OVER ()::int AS total
  FROM (${STOCK}) s
  JOIN (SELECT product_id, coalesce(-sum(quantity) FILTER (WHERE happened_on > $2::date - 7), 0) AS now, coalesce(-sum(quantity) FILTER (WHERE happened_on <= $2::date - 7), 0) AS before
        FROM stock_movements WHERE org_id = $1 AND kind = 'sold' AND happened_on > $2::date - 14 AND happened_on <= $2::date GROUP BY product_id) w ON w.product_id = s.id
  ORDER BY w.now DESC, lower(s.product) LIMIT ${MOST}`;

const DAYS = `
  SELECT count(DISTINCT happened_on) FILTER (WHERE happened_on > $2::date - 7)::int AS now, count(DISTINCT happened_on) FILTER (WHERE happened_on <= $2::date - 7)::int AS before
  FROM stock_movements WHERE org_id = $1 AND kind = 'sold' AND happened_on > $2::date - 14 AND happened_on <= $2::date`;

const GOODS = `
  SELECT m.kind, p.name AS product, p.unit, s.name AS supplier, abs(sum(m.quantity))::float8 AS quantity
  FROM stock_movements m JOIN products p ON p.org_id = m.org_id AND p.product_id = m.product_id
  LEFT JOIN purchase_orders o ON o.org_id = m.org_id AND o.order_number = m.order_number
  LEFT JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
  WHERE m.org_id = $1 AND m.kind = $3 AND m.happened_on > $2::date - 7 AND m.happened_on <= $2::date
  GROUP BY m.kind, p.name, p.unit, s.name ORDER BY quantity DESC, lower(p.name) LIMIT ${MOST}`;

type Goods = Week["goods"]["received"][number] & { kind: string };
const sixDaysBefore = (date: string) => new Date(Date.parse(date) - 6 * 86_400_000).toISOString().slice(0, 10);

export async function showWeek(tenant: TenantContext): Promise<Week> {
  const { orgId } = tenant;
  const to = today();
  const part = await forTenant(tenant, async (db) => {
    const [days] = await db.query<{ now: number; before: number }>(DAYS, [orgId, to]);
    return {
      days,
      sold: await db.query<{ product: string; unit: string; stock: number; quantity: number; before: number; total: number }>(SALES, [orgId, to]),
      received: await db.query<Goods>(GOODS, [orgId, to, "received"]),
      damaged: await db.query<Goods>(GOODS, [orgId, to, "damaged"]),
      orders: await readOpenOrders(db, orgId, to, MOST),
    };
  });
  // The same lists as their own tools show, so the dashboard can't disagree with them.
  const { products, counts } = await listStock(tenant, stockListInput.parse({ limit: MOST }));
  const { requests, more } = await listRequests(tenant, { status: "pending", limit: MOST });

  return {
    from: sixDaysBefore(to),
    to,
    sales: {
      daysRecorded: part.days.now,
      daysRecordedBefore: part.days.before,
      products: part.sold.map(({ total: _total, ...p }) => ({ ...p, daysLeft: p.quantity === 0 ? null : Math.floor((Math.max(p.stock, 0) * part.days.now) / p.quantity) })),
      more: (part.sold[0]?.total ?? 0) - part.sold.length,
    },
    low: { products, counts },
    goods: {
      received: part.received.map(({ product, unit, quantity, supplier }) => ({ product, unit, quantity, supplier })),
      damaged: part.damaged.map(({ product, unit, quantity }) => ({ product, unit, quantity })),
      pending: requests,
      morePending: more,
    },
    orders: part.orders,
  };
}

export function weekText({ from, to, sales, low, goods, orders }: Week): string {
  const list = (lines: string[], none: string) => (lines.length === 0 ? none : `\n${lines.map((l) => `- ${l}`).join("\n")}`);
  const sold = sales.products.map((p) => `${amount(p.quantity, p.unit, p.product)}${sales.daysRecordedBefore === 0 ? "" : ` (${num(p.before)} the week before)`}, ${num(p.stock)} left${p.daysLeft === null ? "" : `, about ${p.daysLeft} days`}`);
  const c = orders.counts;
  return [
    `The shop from ${from} to ${to}, in quantities. The app holds no prices, so it can't say anything about revenue or profit.`,
    `Sold (recorded on ${sales.daysRecorded} of 7 days): ${list(sold, "nothing recorded")}${sales.more > 0 ? `\n- and ${sales.more} more products` : ""}`,
    `Low or to be counted: ${low.counts.low} of ${low.counts.all} products${list(low.products.slice(0, 5).map((p) => `${quoted(p.product)}: ${num(p.stock)}, reorder level ${num(p.reorderLevel)} (${p.status.replace("_", " ")})${p.openOrders.length === 0 ? "" : `. ${orderedWords(p)}`}`), "")}${low.products.some((p) => p.openOrders.length > 0) ? ORDERED_RULE : ""}`,
    `Received: ${list(goods.received.map((g) => `${amount(g.quantity, g.unit, g.product)}${g.supplier === null ? "" : ` from ${quoted(g.supplier)}`}`), "nothing")}`,
    `Damaged: ${list(goods.damaged.map((g) => amount(g.quantity, g.unit, g.product)), "nothing approved")}`,
    `Stock requests that wait for a manager: ${goods.pending.length}${goods.morePending ? " or more" : ""}`,
    `Orders: ${c.waiting} wait for approval, ${c.approved} approved, ${c.partiallyReceived} partly received, ${c.late} late${list(orders.open.map((o) => `order ${o.order} to ${quoted(o.supplier)}, ${o.late ? `late, was expected on ${o.expectedOn}` : o.status === "waiting" ? "waits for approval" : "on its way"}: ${o.items.map((i) => amount(i.stillToCome || i.quantity, i.unit, i.product)).join(", ")}`), "")}`,
  ].join("\n") + DATA_NOTICE;
}
