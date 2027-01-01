// What the stock and order tools share: names, numbers, dates and lookups.
import { z } from "zod";
import { listCompanyMembers } from "../auth/members";
import { forTenant, type Db } from "../db";
import type { Question } from "../security/question";
import { quoted, VISIBLE_LINE } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { ToolInputError } from "./errors";
import type { StockLine } from "./stock-output";

// --- Input -------------------------------------------------------------------

const line = (max: number) => z.string().trim().min(1).max(max).regex(VISIBLE_LINE, "Use one line of ordinary text.");
export const productName = line(100).describe("The product's name in your catalog, e.g. 'Sugar 1 kg'. Capitals don't matter.");
export const supplierName = line(100).describe("The supplier's name, as list_suppliers shows it. Capitals don't matter.");
export const unitName = line(20).describe("What one is counted in, in the plural: 'packets', 'bottles', 'kg'.");
export const reasonText = line(300);
export const quantity = z.number().positive().max(100_000).multipleOf(0.001).describe("How many, in the product's own unit. Up to three decimals, for goods sold by weight.");
export const level = z.number().min(0).max(100_000).multipleOf(0.001);
export const day = z.iso.date().refine((date) => date <= today(), "The date can't be in the future.").optional().describe("YYYY-MM-DD. Leave out for today, in Pakistan.");
export const items = z
  .array(z.object({ product: productName, quantity }))
  .min(1)
  .max(50)
  .refine((list) => new Set(list.map((l) => l.product.toLowerCase())).size === list.length, "Each product may appear only once: add the quantities together.");
export type Item = z.infer<typeof items>[number];

/** The shop's own day. At 2 in the morning in Pakistan it is still yesterday in UTC. */
export function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
}

// --- Words -------------------------------------------------------------------

/** 15, 2.5 or -5: no long tail of decimals. */
export const num = (n: number): string => String(Math.round(n * 1000) / 1000);
export const dayCount = (n: number): string => `${n} ${n === 1 ? "day" : "days"}`;
export const amount = (n: number, unit: string, product: string): string => `${num(n)} ${quoted(unit, 20).slice(1, -1)} of ${quoted(product)}`;

/** What is already ordered, so that nobody orders it twice. Empty when nothing is. */
export const orderedWords = ({ openOrders, unit }: Pick<StockLine, "openOrders" | "unit">): string =>
  openOrders.map((o) => `${num(o.quantity)} ${quoted(unit, 20).slice(1, -1)} already in order ${o.order}, ${o.waiting ? "which waits for approval" : "on its way"}`).join("; ");
/** For the model, when something in the answer is already ordered. */
export const ORDERED_RULE = "\nSome of these are already ordered. Don't advise a second order: tell the user to check that order first.";

/** Turns user IDs into names. Only people of this company are looked up. */
export async function nameReader(tenant: TenantContext): Promise<(userId: string) => string> {
  const names = new Map((await listCompanyMembers(tenant)).map((m) => [m.userId, m.name]));
  return (userId) => names.get(userId) ?? "a former member";
}

// --- Products and their stock ------------------------------------------------

export const STOCK = `
  SELECT p.product_id::float8 AS id, p.name AS product, p.unit, p.reorder_level::float8 AS "reorderLevel", s.name AS supplier,
         coalesce(m.total, 0)::float8 AS stock, coalesce(r.total, 0)::float8 AS pending,
         CASE WHEN coalesce(m.total, 0) < 0 THEN 'count_needed' WHEN coalesce(m.total, 0) = 0 THEN 'out'
              WHEN m.total * 3 <= p.reorder_level THEN 'critical' WHEN m.total <= p.reorder_level THEN 'low'
              WHEN m.total <= p.reorder_level * 1.25 THEN 'near' ELSE 'ok' END AS status,
         coalesce((SELECT json_agg(json_build_object('order', i.order_number, 'quantity', i.rest, 'waiting', i.waiting) ORDER BY i.order_number) FROM (
           SELECT i.order_number, o.status = 'waiting' AS waiting, (i.quantity - coalesce((
                    SELECT sum(c.quantity) FROM stock_movements c WHERE c.org_id = $1 AND c.order_number = i.order_number AND c.product_id = i.product_id), 0))::float8 AS rest
           FROM purchase_order_items i JOIN purchase_orders o ON o.org_id = i.org_id AND o.order_number = i.order_number
           WHERE i.org_id = $1 AND i.product_id = p.product_id AND o.status IN ('waiting', 'approved', 'partially_received')) i WHERE i.rest > 0), '[]'::json) AS "openOrders"
  FROM products p
  LEFT JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
  LEFT JOIN (SELECT product_id, sum(quantity) AS total FROM stock_movements WHERE org_id = $1 GROUP BY product_id) m ON m.product_id = p.product_id
  LEFT JOIN (SELECT product_id, sum(quantity) AS total FROM stock_requests WHERE org_id = $1 AND status = 'pending' GROUP BY product_id) r ON r.product_id = p.product_id
  WHERE p.org_id = $1`;

export type Product = StockLine & { id: number };

/** The products that were named, in the same order, or an error that helps to find the right name. */
export async function findProducts(db: Db, orgId: string, names: string[]): Promise<Product[]> {
  const found = new Map((await db.query<Product>(`${STOCK} AND lower(p.name) = ANY($2::text[])`, [orgId, names.map((n) => n.toLowerCase())])).map((p) => [p.product.toLowerCase(), p]));
  const missing = names.filter((name) => !found.has(name.toLowerCase()));
  if (missing.length > 0) {
    // Another company's product and one that doesn't exist get the same answer.
    const close = await db.query<{ name: string }>(
      `SELECT DISTINCT p.name FROM products p, unnest($2::text[]) AS wanted
       WHERE p.org_id = $1 AND (strpos(lower(p.name), lower(wanted)) > 0 OR strpos(lower(wanted), lower(p.name)) > 0)
       ORDER BY p.name LIMIT 8`,
      [orgId, missing],
    );
    throw new ToolInputError(
      `Your company has no product named ${missing.map((m) => quoted(m)).join(", ")}. Nothing was saved. ` +
        (close.length > 0 ? `Close names: ${close.map((c) => quoted(c.name)).join(", ")}. Ask the user which one they mean.` : "get_low_stock_products with show 'all' lists every product."),
    );
  }
  return names.map((name) => found.get(name.toLowerCase())!);
}

export async function findSupplier(db: Db, orgId: string, name: string): Promise<{ id: number; name: string; phone: string | null }> {
  const [supplier] = await db.query<{ id: number; name: string; phone: string | null }>(
    "SELECT supplier_id::float8 AS id, name, phone FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)", [orgId, name]);
  if (!supplier) throw new ToolInputError(`Your company has no supplier named ${quoted(name)}. Nothing was saved. list_suppliers shows the names.`);
  return supplier;
}

/** The next number in this company. Safe because every write holds the company's lock. */
export async function nextNumber(db: Db, orgId: string, what: "order" | "request"): Promise<number> {
  const [{ next }] = await db.query<{ next: number }>(
    what === "order"
      ? "SELECT coalesce(max(order_number), 0) + 1 AS next FROM purchase_orders WHERE org_id = $1"
      : "SELECT coalesce(max(request_number), 0) + 1 AS next FROM stock_requests WHERE org_id = $1",
    [orgId],
  );
  return next;
}

// --- Writing -----------------------------------------------------------------

/** One write for one company at a time, until this transaction ends. */
export function writeStock<T>(tenant: TenantContext, work: (db: Db) => Promise<T>): Promise<T> {
  return forTenant(tenant, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('stock:' || $1, 0))", [tenant.orgId]);
    return work(db);
  }, { write: true });
}

/** A change that asks first: the question, built from the data, and the change itself. */
export interface Change<Input, Result> {
  /** null: there is nothing to lose this time. */
  question(db: Db, tenant: TenantContext, input: Input): Promise<Question | null>;
  apply(db: Db, tenant: TenantContext, input: Input): Promise<Result>;
}

/**
 * The two halves that confirmedWrite() in src/index.ts needs. Between the user's
 * yes and the change, a colleague may have recorded something. So the question
 * is built once more under the company's lock, and if it reads differently now,
 * the yes was for something else and nothing is saved.
 */
export function askThenWrite<Input, Result>(change: Change<Input, Result>) {
  let agreed: string | undefined;
  return {
    question: async (tenant: TenantContext, input: Input) => {
      const asked = await forTenant(tenant, (db) => change.question(db, tenant, input));
      agreed = asked?.summary;
      return asked;
    },
    run: (tenant: TenantContext, input: Input) =>
      writeStock(tenant, async (db) => {
        if ((await change.question(db, tenant, input))?.summary !== agreed) {
          throw new ToolInputError("The stock changed at the same moment, so nothing was saved. Call again to ask the user with the new figures.");
        }
        return change.apply(db, tenant, input);
      }),
  };
}
