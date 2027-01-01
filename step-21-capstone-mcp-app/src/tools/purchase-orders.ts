// Orders to suppliers. Anyone in the company may write one. It goes nowhere
// until a manager approves it, and the server never contacts a supplier.
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { confirmationToken } from "../security/question";
import { DATA_NOTICE, quoted } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, ToolInputError } from "./errors";
import { ORDER_STATUSES, type OrderList, type PurchaseOrder } from "./purchase-orders-output";
import { amount, type Change, findProducts, findSupplier, items, nameReader, nextNumber, num, supplierName, today, writeStock } from "./stock-store";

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

// --- create_purchase_order ---------------------------------------------------

export const createOrderInput = z.object({
  supplier: supplierName,
  items: items.describe("What to order, one line for each product."),
});

export async function createOrder(tenant: TenantContext, input: z.infer<typeof createOrderInput>): Promise<PurchaseOrder> {
  const saved = await writeStock(tenant, async (db) => {
    const supplier = await findSupplier(db, tenant.orgId, input.supplier);
    const products = await findProducts(db, tenant.orgId, input.items.map((i) => i.product));
    const order = await nextNumber(db, tenant.orgId, "order");
    await db.query("INSERT INTO purchase_orders (org_id, order_number, supplier_id, ordered_on, created_by) VALUES ($1, $2, $3, $4, $5)", [tenant.orgId, order, supplier.id, today(), tenant.userId]);
    await db.query(
      `INSERT INTO purchase_order_items (org_id, order_number, product_id, quantity)
       SELECT $1, $2, product_id, quantity FROM unnest($3::bigint[], $4::numeric[]) AS added (product_id, quantity)`,
      [tenant.orgId, order, products.map((p) => p.id), input.items.map((i) => i.quantity)],
    );
    return readOrder(db, tenant.orgId, order);
  });
  return named(saved, await nameReader(tenant));
}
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

export const getOrderInput = z.object({ order: z.number().int().positive().describe("The order's number.") });
export async function getOrder(tenant: TenantContext, { order }: z.infer<typeof getOrderInput>): Promise<PurchaseOrder> {
  const found = await forTenant(tenant, (db) => readOrder(db, tenant.orgId, order));
  return named(found, await nameReader(tenant));
}
export const getOrderText = (o: PurchaseOrder): string => orderText(o) + DATA_NOTICE;

// --- approve_purchase_order --------------------------------------------------

export const approveOrderInput = z.object({
  order: z.number().int().positive().describe("The order's number."),
  decision: z.enum(["approve", "reject"]),
  expectedOn: z.iso.date().optional().describe("When the supplier said the goods will come, YYYY-MM-DD. Only if the user knows it."),
  confirmationToken,
});

export const approveOrder: Change<z.infer<typeof approveOrderInput>, PurchaseOrder> = {
  async question(db, tenant, { order, decision, expectedOn }) {
    requireAdmin(tenant, "approve_purchase_order");
    const o = await readOrder(db, tenant.orgId, order);
    if (o.status !== "waiting") throw new ToolInputError(`Order ${order} is already ${o.status}. Nothing was changed.`);
    if (expectedOn && expectedOn < today()) throw new ToolInputError("The expected date is in the past. Nothing was changed.");
    const end = decision === "approve" ? `${expectedOn ? `Expected on ${expectedOn}. ` : ""}The server doesn't contact the supplier: you still have to phone.` : "A rejected order can't be approved later.";
    return { summary: `${decision === "approve" ? "Approve" : "Reject"} this order.\n${orderText(o).replace(/, by ".*$/m, "")}\n${end}`, type: decision };
  },
  async apply(db, tenant, { order, decision, expectedOn }) {
    await db.query(
      "UPDATE purchase_orders SET status = $3, expected_on = $4, decided_by = $5, decided_at = now() WHERE org_id = $1 AND order_number = $2 AND status = 'waiting'",
      [tenant.orgId, order, decision === "approve" ? "approved" : "rejected", decision === "approve" ? (expectedOn ?? null) : null, tenant.userId],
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
