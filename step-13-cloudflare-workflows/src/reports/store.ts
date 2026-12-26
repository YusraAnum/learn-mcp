// The SQL of a report. Every function runs inside forTenant(), names the
// company in every statement, and has row-level security behind it.
//
// Every write says which state it moves the report from. That is what makes a
// repeated step harmless: the second time, the report has already moved on.
import { z } from "zod";
import type { Db } from "../db";
import type { PageTotals, Total, YearTotals } from "./totals";

const line = z.object({ label: z.string(), orders: z.number().int(), units: z.number().int(), revenue: z.number() });
export const reportSummary = z.object({
  orders: z.number().int(),
  units: z.number().int(),
  revenue: z.number(),
  byMonth: z.array(line),
  topProducts: z.array(line),
  topCustomers: z.array(line),
});
export type ReportSummary = z.infer<typeof reportSummary>;

export type ReportStatus = "building" | "waiting" | "published" | "refused" | "expired" | "failed";
export interface ReportRow {
  reportId: string;
  year: number;
  status: ReportStatus;
  currentStep: string;
  summary: ReportSummary | null;
  reason: string | null;
  startedAt: string;
  /** Seconds since it was started. */
  age: number;
}

const COLUMNS = `report_id AS "reportId", year, status, current_step AS "currentStep", summary, reason,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "startedAt",
  extract(epoch FROM now() - created_at)::int AS age`;

/**
 * Records a new report (null), or returns the unfinished one for the same year.
 * The unique index decides, even for two calls at once. "try again" is the rare
 * case that the other one finished in between: nothing was recorded.
 */
export async function recordReport(db: Db, orgId: string, input: { reportId: string; userId: string; year: number }): Promise<ReportRow | "try again" | null> {
  const inserted = await db.query(
    `INSERT INTO reports (org_id, report_id, created_by, year) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, year) WHERE status IN ('building', 'waiting') DO NOTHING RETURNING report_id`,
    [orgId, input.reportId, input.userId, input.year],
  );
  if (inserted.length > 0) return null;
  const [open] = await db.query<ReportRow>(`SELECT ${COLUMNS} FROM reports WHERE org_id = $1 AND year = $2 AND status IN ('building', 'waiting')`, [orgId, input.year]);
  return open ?? "try again";
}

/** One report of the company, or its newest one. */
export async function findReport(db: Db, orgId: string, reportId?: string): Promise<ReportRow | null> {
  const [row] = await db.query<ReportRow>(
    `SELECT ${COLUMNS} FROM reports WHERE org_id = $1 AND ($2::uuid IS NULL OR report_id = $2::uuid) ORDER BY created_at DESC LIMIT 1`,
    [orgId, reportId ?? null],
  );
  return row ?? null;
}

const SET_STEP = "UPDATE reports SET current_step = $3 WHERE org_id = $1 AND report_id = $2 AND status = 'building'";

/** The newest order there is now. Orders added while the report is being built stay out, so its pages belong together. */
export async function newestOrder(db: Db, orgId: string): Promise<number> {
  const [row] = await db.query<{ id: number }>("SELECT coalesce(max(order_id), 0)::float8 AS id FROM orders WHERE org_id = $1", [orgId]);
  return row.id;
}

// Postgres does the grouping, so a page of 500 orders costs the Worker almost
// no CPU and saves a small result. Only IDs leave the database here: the
// Workflow's saved state never holds a customer's or a product's name.
// The empty grouping always gives one row, so a page whose orders have no
// lines still says where the next page starts.
const PAGE = `
  WITH page AS (
    SELECT order_id, customer_id, to_char(order_date, 'YYYY-MM') AS month FROM orders
    WHERE org_id = $1 AND order_date >= make_date($2, 1, 1) AND order_date < make_date($2 + 1, 1, 1)
      AND order_id > $3 AND order_id <= $4
    ORDER BY order_id LIMIT $5
  ), lines AS (
    SELECT p.order_id, p.customer_id, p.month, i.product_id, i.quantity, i.quantity * i.unit_price * 100 AS cents
    FROM page p JOIN order_items i ON i.org_id = $1 AND i.order_id = p.order_id
  )
  SELECT CASE WHEN grouping(month) = 0 THEN 'month' WHEN grouping(product_id) = 0 THEN 'product' WHEN grouping(customer_id) = 0 THEN 'customer' ELSE 'page' END AS kind,
         coalesce(month, product_id::text, customer_id::text) AS key,
         count(DISTINCT order_id)::int AS orders, sum(quantity)::int AS units, sum(cents)::float8 AS cents,
         (SELECT max(order_id) FROM page)::float8 AS "lastOrderId", (SELECT count(*) FROM page)::int AS "pageSize"
  FROM lines GROUP BY GROUPING SETS ((month), (product_id), (customer_id), ())`;

export async function readPage(db: Db, orgId: string, input: { reportId: string; year: number; after: number; upTo: number; size: number; page: number }): Promise<PageTotals> {
  await db.query(SET_STEP, [orgId, input.reportId, `Reading orders, page ${input.page}`]);
  const rows = await db.query<Total & { kind: string; key: string; lastOrderId: number; pageSize: number }>(PAGE, [orgId, input.year, input.after, input.upTo, input.size]);
  const pick = (kind: string) => rows.filter((r) => r.kind === kind).map(({ key, orders, units, cents }) => ({ key, orders, units, cents }));
  return {
    // null: this was the last page.
    lastOrderId: rows[0].pageSize === input.size ? rows[0].lastOrderId : null,
    byMonth: pick("month"),
    byProduct: pick("product"),
    byCustomer: pick("customer"),
  };
}

/** Puts names to the IDs, saves the report and puts it up for approval. */
export async function saveReport(db: Db, orgId: string, reportId: string, totals: YearTotals): Promise<void> {
  const names = async (sql: string, groups: { key: string }[]) => new Map((await db.query<{ id: string; name: string }>(sql, [orgId, groups.map((g) => g.key)])).map((r) => [r.id, r.name]));
  const products = await names("SELECT product_id::text AS id, name FROM products WHERE org_id = $1 AND product_id = ANY($2::bigint[])", totals.topProducts);
  const customers = await names("SELECT customer_id::text AS id, name FROM customers WHERE org_id = $1 AND customer_id = ANY($2::bigint[])", totals.topCustomers);
  const lines = (groups: (Total & { key: string })[], label: (key: string) => string) => groups.map((g) => ({ label: label(g.key), orders: g.orders, units: g.units, revenue: g.cents / 100 }));
  const summary: ReportSummary = {
    orders: totals.total.orders,
    units: totals.total.units,
    revenue: totals.total.cents / 100,
    byMonth: lines(totals.byMonth, (key) => key),
    topProducts: lines(totals.topProducts, (key) => products.get(key) ?? "(no name)"),
    topCustomers: lines(totals.topCustomers, (key) => customers.get(key) ?? "(no name)"),
  };
  await db.query("UPDATE reports SET summary = $3, status = 'waiting', current_step = 'Waiting for an admin''s approval' WHERE org_id = $1 AND report_id = $2 AND status = 'building'", [
    orgId,
    reportId,
    JSON.stringify(summary),
  ]);
}

/** Publishes a report that is waiting. Returns the state it is in afterwards: a repeat finds it already published. */
export async function publishReport(db: Db, orgId: string, reportId: string, approvedBy: string): Promise<ReportStatus | null> {
  await db.query("UPDATE reports SET status = 'published', approved_by = $3, current_step = 'Done', finished_at = now() WHERE org_id = $1 AND report_id = $2 AND status = 'waiting'", [orgId, reportId, approvedBy]);
  return (await findReport(db, orgId, reportId))?.status ?? null;
}

/** Ends an unfinished report without publishing it. A finished one is left as it is. */
export async function endReport(db: Db, orgId: string, reportId: string, status: "refused" | "expired" | "failed", reason: string): Promise<void> {
  await db.query("UPDATE reports SET status = $3, reason = $4, finished_at = now() WHERE org_id = $1 AND report_id = $2 AND status IN ('building', 'waiting')", [orgId, reportId, status, reason]);
}
