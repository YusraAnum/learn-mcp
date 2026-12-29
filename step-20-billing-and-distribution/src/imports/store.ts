// The SQL of an import. Every function runs inside forTenant(), names the
// company in every statement, and has row-level security behind it.
import type { Plan } from "../billing/plans";
import type { Db } from "../db";
import { recordThresholds } from "../events/outbox";
import type { TenantEnvelope } from "../tenant/names";
import { checkRow, quote, type ImportOrder, type RowFailure } from "./rows";
import type { CsvRow } from "./csv";

export type Settled = { outcome: "saved"; saved: number; failed: number } | { outcome: "already refused" | "unknown import" };

// FOR UPDATE: messages of one import take turns here, so a message delivered
// twice at the same moment waits, and then finds its rows already settled.
const LOCK_IMPORT = `
  SELECT refused_reason AS "refusedReason" FROM imports
  WHERE org_id = $1 AND import_id = $2 AND created_by = $3 FOR UPDATE`;
const SETTLED_ROWS = `
  SELECT import_row AS row FROM orders WHERE org_id = $1 AND import_id = $2 AND import_row = ANY($3::int[])
  UNION ALL
  SELECT row_number FROM import_failures WHERE org_id = $1 AND import_id = $2 AND row_number = ANY($3::int[])`;
const FIND_CUSTOMERS = "SELECT customer_id::int AS id, email FROM customers WHERE org_id = $1 AND email = ANY($2::text[])";
const FIND_PRODUCTS = "SELECT product_id::int AS id, name FROM products WHERE org_id = $1 AND lower(name) = ANY($2::text[])";
const INSERT_ORDERS = `
  INSERT INTO orders (org_id, import_id, import_row, order_number, customer_id, order_date)
  SELECT $1, $2::uuid, r.import_row, r.order_number, r.customer_id, r.order_date
  FROM unnest($3::int[], $4::text[], $5::bigint[], $6::date[]) AS r(import_row, order_number, customer_id, order_date)`;
// The price is the one in the file: what the customer paid then, not today's list price.
const INSERT_LINES = `
  INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
  SELECT $1, o.order_id, r.product_id, r.quantity, r.unit_price
  FROM unnest($3::int[], $4::bigint[], $5::int[], $6::numeric[]) AS r(import_row, product_id, quantity, unit_price)
  JOIN orders o ON o.org_id = $1 AND o.import_id = $2::uuid AND o.import_row = r.import_row`;
const INSERT_FAILURES = `
  INSERT INTO import_failures (org_id, import_id, row_number, reason)
  SELECT $1, $2::uuid, f.row_number, f.reason FROM unnest($3::int[], $4::text[]) AS f(row_number, reason)`;
const REFUSE = "UPDATE imports SET refused_reason = $3 WHERE org_id = $1 AND import_id = $2 AND refused_reason IS NULL";

/** The plan the company had when the import was started. */
export async function startedPlan(db: Db, orgId: string, importId: string): Promise<Plan | null> {
  const [row] = await db.query<{ plan: Plan }>("SELECT started_plan AS plan FROM imports WHERE org_id = $1 AND import_id = $2", [orgId, importId]);
  return row?.plan ?? null;
}

interface Owner {
  orgId: string;
  userId: string;
}

/** Locks the import and returns the rows not settled yet, or why there is nothing to do. */
async function openRows(db: Db, owner: Owner, importId: string, rows: CsvRow[]): Promise<CsvRow[] | "already refused" | "unknown import"> {
  const [found] = await db.query<{ refusedReason: string | null }>(LOCK_IMPORT, [owner.orgId, importId, owner.userId]);
  if (!found) return "unknown import"; // not this company's, or not this user's
  if (found.refusedReason) return "already refused";
  const settled = new Set((await db.query<{ row: number }>(SETTLED_ROWS, [owner.orgId, importId, rows.map((r) => r.row)])).map((r) => r.row));
  return rows.filter((r) => !settled.has(r.row));
}

/** Imported orders have their own numbers, so the import doesn't use up SO-2025-0001 and on. */
export function importedOrderNumber(importId: string, row: number): string {
  return `IMP-${importId.replaceAll("-", "").slice(0, 12).toUpperCase()}-${String(row).padStart(4, "0")}`;
}

/** Writes one message's rows: an order for each good one, a reason for each bad one. All of it, or none. */
export async function saveRows(db: Db, owner: TenantEnvelope, importId: string, rows: CsvRow[]): Promise<Settled> {
  const open = await openRows(db, owner, importId, rows);
  if (typeof open === "string") return { outcome: open };

  const failures: RowFailure[] = [];
  const checked: ImportOrder[] = [];
  const today = new Date().toISOString().slice(0, 10);
  for (const row of open) {
    const result = checkRow(row, today);
    if ("reason" in result) failures.push(result);
    else checked.push(result);
  }

  const orders: (ImportOrder & { customerId: number; productId: number })[] = [];
  if (checked.length > 0) {
    const customers = await db.query<{ id: number; email: string }>(FIND_CUSTOMERS, [owner.orgId, [...new Set(checked.map((o) => o.email))]]);
    const products = await db.query<{ id: number; name: string }>(FIND_PRODUCTS, [owner.orgId, [...new Set(checked.map((o) => o.product.toLowerCase()))]]);
    const customerIds = new Map(customers.map((c) => [c.email, c.id]));
    const productIds = new Map(products.map((p) => [p.name.toLowerCase(), p.id]));
    for (const order of checked) {
      const customerId = customerIds.get(order.email);
      const productId = productIds.get(order.product.toLowerCase());
      // Another company's customer or product looks exactly like one that doesn't exist.
      if (customerId !== undefined && productId !== undefined) orders.push({ ...order, customerId, productId });
      else {
        const reasons = [
          ...(customerId === undefined ? [`Your company has no customer with the email ${quote(order.email)}.`] : []),
          ...(productId === undefined ? [`Your catalog has no product named ${quote(order.product)}.`] : []),
        ];
        failures.push({ row: order.row, reason: reasons.join(" ") });
      }
    }
  }

  if (orders.length > 0) {
    const numbers = orders.map((o) => o.row);
    await db.query(INSERT_ORDERS, [owner.orgId, importId, numbers, orders.map((o) => importedOrderNumber(importId, o.row)), orders.map((o) => o.customerId), orders.map((o) => o.orderDate)]);
    await db.query(INSERT_LINES, [owner.orgId, importId, numbers, orders.map((o) => o.productId), orders.map((o) => o.quantity), orders.map((o) => o.unitPrice)]);
    // No order.created for an import (src/events/definitions.ts), but it can take a month past its target.
    await recordThresholds(db, owner, orders.map((o) => ({ orderDate: o.orderDate, amount: Math.round(o.quantity * o.unitPrice * 100) / 100 })));
  }
  await insertFailures(db, owner.orgId, importId, failures);
  return { outcome: "saved", saved: orders.length, failed: failures.length };
}

/** For messages that ran out of retries: their rows failed, unless an earlier try did settle them. */
export async function giveUpRows(db: Db, owner: Owner, importId: string, rows: CsvRow[], reason: string): Promise<Settled> {
  const open = await openRows(db, owner, importId, rows);
  if (typeof open === "string") return { outcome: open };
  await insertFailures(db, owner.orgId, importId, open.map(({ row }) => ({ row, reason })));
  return { outcome: "saved", saved: 0, failed: open.length };
}

/** Stops an import: its remaining rows are never written. A message whose rows are all settled stops nothing. */
export async function refuseRows(db: Db, owner: Owner, importId: string, rows: CsvRow[], reason: string): Promise<void> {
  const open = await openRows(db, owner, importId, rows);
  if (typeof open !== "string" && open.length > 0) await db.query(REFUSE, [owner.orgId, importId, reason]);
}

async function insertFailures(db: Db, orgId: string, importId: string, failures: RowFailure[]): Promise<void> {
  if (failures.length > 0) await db.query(INSERT_FAILURES, [orgId, importId, failures.map((f) => f.row), failures.map((f) => f.reason)]);
}
