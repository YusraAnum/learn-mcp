// Orders to suppliers. Anyone in the company may write one. It goes nowhere
// until a manager approves it, and the server never contacts a supplier.
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { confirmationToken } from "../security/question";
import { DATA_NOTICE, quoted } from "../security/text";
import type { Week } from "./week-output";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, ToolInputError } from "./errors";
import { ORDER_STATUSES, type OrderCard, type OrderList, type PurchaseOrder } from "./purchase-orders-output";
import { readDailySales } from "./reorder-form";
import { amount, findProducts, findSupplier, items, nameReader, nextNumber, num, type Product, supplierName, today } from "./stock-store";
import type { Change } from "./stock-write";

const ORDERS = `
  SELECT o.order_number AS "order", s.name AS supplier, s.phone, o.status, o.ordered_on::text AS "orderedOn", o.expected_on::text AS "expectedOn",
         o.received_on::text AS "receivedOn", o.created_by AS "createdBy", o.decided_by AS "decidedBy", o.closed_by AS "closedBy",
         (SELECT json_agg(json_build_object('product', p.name, 'unit', p.unit, 'quantity', i.quantity::float8, 'received', came.total::float8,
                   'stillToCome', CASE WHEN o.status IN ('approved', 'partially_received') THEN greatest(i.quantity - came.total, 0)::float8 ELSE 0 END,
                   'cancelled', CASE WHEN o.status = 'closed' THEN greatest(i.quantity - came.total, 0)::float8 ELSE 0 END) ORDER BY lower(p.name))
          FROM purchase_order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
          CROSS JOIN LATERAL (SELECT coalesce(sum(m.quantity), 0) AS total FROM stock_movements m
                              WHERE m.org_id = i.org_id AND m.order_number = i.order_number AND m.product_id = i.product_id) came
          WHERE i.org_id = o.org_id AND i.order_number = o.order_number) AS items
  FROM purchase_orders o JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
  WHERE o.org_id = $1`;

/** People are still IDs here: named() puts in their names. */
export async function readOrder(db: Db, orgId: string, order: number): Promise<PurchaseOrder> {
  const [found] = await db.query<PurchaseOrder>(`${ORDERS} AND o.order_number = $2`, [orgId, order]);
  if (!found) throw new ToolInputError(`Your company has no order ${order}. Nothing was changed. list_purchase_orders shows them.`);
  return found;
}

const named = (o: PurchaseOrder, name: (id: string) => string): PurchaseOrder => ({ ...o, createdBy: name(o.createdBy), decidedBy: o.decidedBy === null ? null : name(o.decidedBy), closedBy: o.closedBy === null ? null : name(o.closedBy) });

/** What the supplier still has to bring. */
export const stillToCome = (o: PurchaseOrder) => o.items.filter((i) => i.stillToCome > 0).map(({ product, unit, stillToCome: quantity }) => ({ product, unit, quantity }));

/** " (28 came, 2 still to come)", once something happened. */
const progress = (i: PurchaseOrder["items"][number]) => {
  const parts = [...(i.received > 0 ? [`${num(i.received)} came`] : []), ...(i.received > 0 && i.stillToCome > 0 ? [`${num(i.stillToCome)} still to come`] : []), ...(i.cancelled > 0 ? [`${num(i.cancelled)} cancelled`] : [])];
  return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
};

function orderText(o: PurchaseOrder): string {
  const dates = [`written ${o.orderedOn}`, ...(o.expectedOn === null ? [] : [`expected ${o.expectedOn}`]), ...(o.receivedOn === null ? [] : [`received ${o.receivedOn}`])];
  return `Order ${o.order} to ${quoted(o.supplier)}${o.phone === null ? "" : ` (${quoted(o.phone)})`}: ${o.status.replace("_", " ")}, ${dates.join(", ")}, by ${quoted(o.createdBy)}\n${o.items.map((i) => `- ${amount(i.quantity, i.unit, i.product)}${progress(i)}`).join("\n")}`;
}

/**
 * What is already ordered of these products and hasn't come, one line for each
 * order: how many, from whom, and how far the order is (NOTES.md, decision 20).
 * `except` is the order that the question itself is about.
 */
async function alreadyOrdered(db: Db, orgId: string, products: Product[], except?: number): Promise<string[]> {
  const open = products.flatMap((p) => p.openOrders.filter((o) => o.order !== except).map((o) => ({ ...o, product: p.product, unit: p.unit })));
  if (open.length === 0) return [];
  const orders = new Map((await db.query<{ order: number; supplier: string; expectedOn: string | null }>(
    `SELECT o.order_number AS "order", s.name AS supplier, o.expected_on::text AS "expectedOn"
     FROM purchase_orders o JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
     WHERE o.org_id = $1 AND o.order_number = ANY($2::int[])`,
    [orgId, open.map((o) => o.order)],
  )).map((o) => [o.order, o]));
  const lines = open.map((o) => {
    const { supplier, expectedOn } = orders.get(o.order)!;
    const progress = o.waiting ? "waiting for approval" : expectedOn === null ? "approved" : `expected ${expectedOn}${expectedOn < today() ? ", LATE" : ""}`;
    return `- ${amount(o.quantity, o.unit, o.product)} in order ${o.order} to ${quoted(supplier)}: ${progress}`;
  });
  return lines.length <= MAX_OPEN_LINES ? lines : [...lines.slice(0, MAX_OPEN_LINES), `- and ${lines.length - MAX_OPEN_LINES} more`];
}
/** More than this and nobody reads the question. */
const MAX_OPEN_LINES = 10;

// --- create_purchase_order ---------------------------------------------------

export const createOrderInput = z.object({
  supplier: supplierName,
  items: items.describe("What to order, one line for each product."),
  confirmationToken,
});

export const createOrder: Change<z.infer<typeof createOrderInput>, PurchaseOrder> = {
  // A first order has nothing to lose: it waits for a manager. A second one for
  // the same goods is easily a mistake, so the person who writes it says yes.
  async question(db, tenant, input) {
    const supplier = await findSupplier(db, tenant.orgId, input.supplier);
    const products = await findProducts(db, tenant.orgId, input.items.map((i) => i.product));
    const open = await alreadyOrdered(db, tenant.orgId, products);
    if (open.length === 0) return null;
    const wanted = products.map((p, i) => `- ${amount(input.items[i].quantity, p.unit, p.product)}`);
    return { summary: `Already ordered, and not here yet:\n${open.join("\n")}\nDo you still want to write a new order to ${quoted(supplier.name)}?\n${wanted.join("\n")}\nThe new order comes on top of that. It waits for a manager's approval.`, type: "order" };
  },
  async apply(db, tenant, input) {
    const supplier = await findSupplier(db, tenant.orgId, input.supplier);
    const products = await findProducts(db, tenant.orgId, input.items.map((i) => i.product));
    const order = await nextNumber(db, tenant.orgId, "order");
    await db.query("INSERT INTO purchase_orders (org_id, order_number, supplier_id, ordered_on, created_by) VALUES ($1, $2, $3, $4, $5)", [tenant.orgId, order, supplier.id, today(), tenant.userId]);
    await db.query(
      `INSERT INTO purchase_order_items (org_id, order_number, product_id, quantity)
       SELECT $1, $2, product_id, quantity FROM unnest($3::bigint[], $4::numeric[]) AS added (product_id, quantity)`,
      [tenant.orgId, order, products.map((p) => p.id), input.items.map((i) => i.quantity)],
    );
    return named(await readOrder(db, tenant.orgId, order), await nameReader(tenant));
  },
};
export const createdOrderText = (o: PurchaseOrder): string => `${orderText(o)}\nIt waits for a manager's approval, and nothing was sent to the supplier.${DATA_NOTICE}`;

// --- list_purchase_orders, get_purchase_order --------------------------------

export const listOrdersInput = z.object({
  status: z.enum(ORDER_STATUSES).optional().describe("Only these. waiting: for a manager's approval."),
  supplier: z.string().trim().min(1).max(100).optional().describe("Only orders to this supplier."),
  before: z.number().int().positive().optional().describe("For older orders: the lowest order number you already have."),
  limit: z.number().int().min(1).max(20).default(10),
});

export async function listOrders(tenant: TenantContext, { status, supplier, before, limit }: z.infer<typeof listOrdersInput>): Promise<OrderList> {
  const rows = await forTenant(tenant, (db) =>
    db.query<PurchaseOrder>(
      `${ORDERS} AND ($2::text IS NULL OR o.status = $2) AND ($3::text IS NULL OR lower(s.name) = lower($3)) AND ($4::int IS NULL OR o.order_number < $4)
       ORDER BY o.order_number DESC LIMIT $5`,
      [tenant.orgId, status ?? null, supplier ?? null, before ?? null, limit + 1],
    ),
  );
  const name = await nameReader(tenant);
  return { orders: rows.slice(0, limit).map((o) => named(o, name)), more: rows.length > limit };
}
export const orderListText = ({ orders, more }: OrderList): string =>
  orders.length === 0 ? "No orders match." : `${orders.map(orderText).join("\n")}${more ? `\nOlder orders: call again with before ${orders[orders.length - 1].order}.` : ""}${DATA_NOTICE}`;

/** What isn't finished yet, for the dashboard: late ones first, then those that wait for approval. */
export async function readOpenOrders(db: Db, orgId: string, today: string, limit: number): Promise<Week["orders"]> {
  const late = `(status IN ('approved', 'partially_received') AND "expectedOn" < $2)`;
  const [counts] = await db.query<Week["orders"]["counts"]>(
    `SELECT count(*) FILTER (WHERE status = 'waiting')::int AS waiting, count(*) FILTER (WHERE status = 'approved')::int AS approved,
            count(*) FILTER (WHERE status = 'partially_received')::int AS "partiallyReceived", count(*) FILTER (WHERE ${late})::int AS late
     FROM (SELECT status, expected_on::text AS "expectedOn" FROM purchase_orders WHERE org_id = $1) o`, [orgId, today]);
  const open = await db.query<PurchaseOrder & { late: boolean }>(
    `SELECT *, coalesce(${late}, false) AS late FROM (${ORDERS}) o WHERE status IN ('waiting', 'approved', 'partially_received')
     ORDER BY late DESC, status = 'waiting' DESC, "order" LIMIT $3`, [orgId, today, limit]);
  return {
    counts,
    open: open.map((o) => ({ order: o.order, supplier: o.supplier, phone: o.phone, status: o.status, expectedOn: o.expectedOn, late: o.late, items: o.items.map(({ cancelled: _cancelled, ...i }) => i) })),
  };
}

export const getOrderInput = z.object({ order: z.number().int().positive().describe("The order's number.") });

// An order itself is never edited, so this is all that can happen to one. What
// one person received in one go is one event: it was saved in one transaction.
const HISTORY = `
  SELECT event, "by", to_char(at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS at, goods FROM (
    SELECT status_then AS event, "by", at, '[]'::json AS goods FROM purchase_orders o
    CROSS JOIN LATERAL (VALUES (CASE WHEN o.status = 'rejected' THEN 'rejected' ELSE 'approved' END, o.decided_by, o.decided_at), ('closed', o.closed_by, o.closed_at)) AS e (status_then, "by", at)
    WHERE o.org_id = $1 AND o.order_number = $2 AND at IS NOT NULL
    UNION ALL
    SELECT 'received', m.entered_by, m.entered_at, json_agg(json_build_object('product', p.name, 'unit', p.unit, 'quantity', m.quantity::float8) ORDER BY lower(p.name))
    FROM stock_movements m JOIN products p ON p.org_id = m.org_id AND p.product_id = m.product_id
    WHERE m.org_id = $1 AND m.order_number = $2 GROUP BY m.entered_by, m.entered_at
  ) AS events ORDER BY events.at`;

/** When the goods would come if they were ordered today. The longest delivery of the products decides. */
const LIKELY = `
  SELECT ($3::date + max(p.delivery_days))::text AS "likelyOn" FROM purchase_order_items i
  JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id WHERE i.org_id = $1 AND i.order_number = $2`;

export async function getOrder(tenant: TenantContext, { order }: z.infer<typeof getOrderInput>): Promise<OrderCard> {
  const { orgId } = tenant;
  const card = await forTenant(tenant, async (db) => {
    const o = await readOrder(db, orgId, order);
    const products = await findProducts(db, orgId, o.items.map((i) => i.product));
    const sales = await readDailySales(db, orgId, products.map((p) => p.id));
    const waiting = o.status === "waiting";
    const [{ likelyOn }] = await db.query<{ likelyOn: string | null }>(LIKELY, [orgId, order, today()]);
    return {
      ...o,
      items: o.items.map((item, i) => ({ ...item, stock: products[i].stock, reorderLevel: products[i].reorderLevel, dailySales: sales.get(products[i].id) ?? null })),
      likelyOn: waiting ? likelyOn : null,
      // Only for showing the buttons: approve_purchase_order checks the role itself.
      canDecide: waiting && tenant.role === "admin",
      history: await db.query<OrderCard["history"][number]>(HISTORY, [orgId, order]),
    };
  });
  const name = await nameReader(tenant);
  const written = { event: "written" as const, by: card.createdBy, at: card.orderedOn, goods: [] };
  return { ...card, ...named(card, name), items: card.items, history: [written, ...card.history].map((e) => ({ ...e, by: name(e.by) })) };
}

export function getOrderText(o: OrderCard): string {
  const now = o.items.map((i) => `- ${quoted(i.product)}: ${num(i.stock)} in the shop, reorder level ${num(i.reorderLevel)}, ${i.dailySales === null ? "no sales recorded" : `sells about ${num(i.dailySales)} a day`}`);
  const history = o.history.map((e) => `- ${e.at}: ${e.event} by ${quoted(e.by)}${e.goods.length > 0 ? `, ${e.goods.map((g) => amount(g.quantity, g.unit, g.product)).join(", ")}` : ""}`);
  const waits = o.status !== "waiting" ? "" : `\n${o.likelyOn === null ? "" : `If it is approved today, the goods would come around ${o.likelyOn}. `}${o.canDecide ? "The user can approve or reject it on the card, or in the chat with approve_purchase_order." : "A manager has to approve it."}`;
  return `${orderText(o)}\nNow:\n${now.join("\n")}\nHistory:\n${history.join("\n")}${waits}${DATA_NOTICE}`;
}

// --- approve_purchase_order --------------------------------------------------

export const approveOrderInput = z.object({
  order: z.number().int().positive().describe("The order's number."),
  decision: z.enum(["approve", "reject"]),
  expectedOn: z.iso.date().optional().describe("When the supplier said the goods will come, YYYY-MM-DD. Only if the user knows it. Left out: today and the delivery days of the products."),
  confirmationToken,
});

/** Without a date the app could never say that the order is late. null: no product has its delivery days. */
async function expectedDay(db: Db, orgId: string, order: number, said: string | undefined): Promise<string | null> {
  return said ?? (await db.query<{ likelyOn: string | null }>(LIKELY, [orgId, order, today()]))[0].likelyOn;
}

export const approveOrder: Change<z.infer<typeof approveOrderInput>, PurchaseOrder> = {
  async question(db, tenant, { order, decision, expectedOn }) {
    requireAdmin(tenant, "approve_purchase_order");
    const o = await readOrder(db, tenant.orgId, order);
    if (o.status !== "waiting") throw new ToolInputError(`Order ${order} is already ${o.status}. Nothing was changed.`);
    if (expectedOn && expectedOn < today()) throw new ToolInputError("The expected date is in the past. Nothing was changed.");
    if (expectedOn && Date.parse(expectedOn) - Date.parse(today()) > 365 * 86_400_000) throw new ToolInputError("The expected date is more than a year away. Nothing was changed.");
    const expected = decision === "approve" ? await expectedDay(db, tenant.orgId, order, expectedOn) : null;
    const end = decision === "approve" ? `${expected ? `Expected on ${expected}. If it is late, the app reminds you from the next morning.` : "No day is known for the delivery, so the app can't remind you if it is late."} The server doesn't contact the supplier: you still have to phone.` : "A rejected order can't be approved later.";
    // The manager is the last one who can stop a double order.
    const also = decision === "approve" ? await alreadyOrdered(db, tenant.orgId, await findProducts(db, tenant.orgId, o.items.map((i) => i.product)), order) : [];
    const double = also.length === 0 ? "" : `\nALSO in another open order, so this comes on top:\n${also.join("\n")}`;
    return { summary: `Do you really want to ${decision} this order?\n${orderText(o).replace(/, by ".*$/m, "")}${double}\n${end}`, type: decision };
  },
  async apply(db, tenant, { order, decision, expectedOn }) {
    await db.query(
      "UPDATE purchase_orders SET status = $3, expected_on = $4, decided_by = $5, decided_at = now() WHERE org_id = $1 AND order_number = $2 AND status = 'waiting'",
      [tenant.orgId, order, decision === "approve" ? "approved" : "rejected", decision === "approve" ? await expectedDay(db, tenant.orgId, order, expectedOn) : null, tenant.userId],
    );
    return named(await readOrder(db, tenant.orgId, order), await nameReader(tenant));
  },
};
export const approvedOrderText = (o: PurchaseOrder): string => `${orderText(o)}${o.status === "approved" ? "\nThe server told nobody: the user must phone the supplier." : ""}${DATA_NOTICE}`;

// --- cancel_order_remainder ----------------------------------------------------

export const cancelRemainderInput = z.object({ order: z.number().int().positive().describe("The order's number."), confirmationToken });

export const cancelRemainder: Change<z.infer<typeof cancelRemainderInput>, PurchaseOrder> = {
  async question(db, tenant, { order }) {
    requireAdmin(tenant, "cancel_order_remainder");
    const o = await readOrder(db, tenant.orgId, order);
    if (o.status !== "approved" && o.status !== "partially_received") {
      throw new ToolInputError(`Order ${order} is ${o.status.replace("_", " ")}, so nothing is still to come. Nothing was changed.`);
    }
    const rest = stillToCome(o).map((i) => `- ${amount(i.quantity, i.unit, i.product)}`).join("\n");
    return { summary: `Cancel what is still to come from order ${order} to ${quoted(o.supplier)}:\n${rest}\nThe order is then closed, and nothing more can be received on it. The stock stays as it is. The server doesn't contact the supplier.`, type: "cancel" };
  },
  async apply(db, tenant, { order }) {
    await db.query("UPDATE purchase_orders SET status = 'closed', closed_by = $3, closed_at = now() WHERE org_id = $1 AND order_number = $2 AND status IN ('approved', 'partially_received')", [tenant.orgId, order, tenant.userId]);
    return named(await readOrder(db, tenant.orgId, order), await nameReader(tenant));
  },
};
export const cancelledRemainderText = (o: PurchaseOrder): string => `${orderText(o)}\nThe server told nobody: the user may want to phone the supplier.${DATA_NOTICE}`;
