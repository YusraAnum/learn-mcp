// The SQL of a report. Every function runs inside forTenant(), names the
// company in every statement, and has row-level security behind it.
//
// Every write says which state it moves the report from. That is what makes a
// repeated step harmless: the second time, the report has already moved on.
import type { Plan } from "../billing/plans";
import type { Db } from "../db";
import type { ReportSummary } from "../tools/reports-output";
import type { PageTotals, Total, YearTotals } from "./totals";

/** Both days included, as "2025-01-31". */
export interface DateRange {
  from: string;
  to: string;
}
export const calendarYear = (year: number): DateRange => ({ from: `${year}-01-01`, to: `${year}-12-31` });
/** Both days count, so 2025-01-01 to 2025-12-31 is exactly one year and not longer. */
export function isLongerThan({ from, to }: DateRange, years: number): boolean {
  const end = new Date(`${from}T00:00:00Z`);
  end.setUTCFullYear(end.getUTCFullYear() + years);
  return new Date(`${to}T00:00:00Z`) >= end;
}
/** A report of more than a year is only built after the person who asked for it says so. */
export const isLongerThanAYear = (range: DateRange): boolean => isLongerThan(range, 1);

/** Counts for more in the plan: a calendar year is one, eleven months are not. */
export const isAYearOrMore = ({ from, to }: DateRange): boolean => isLongerThan({ from, to: new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) }, 1);

export type ReportStatus = "building" | "confirming" | "waiting" | "published" | "refused" | "expired" | "failed" | "cancelled";
export interface ReportRow extends DateRange {
  reportId: string;
  /** Who started it: the only one who may answer its question. */
  createdBy: string;
  status: ReportStatus;
  currentStep: string;
  summary: ReportSummary | null;
  reason: string | null;
  /** How many orders it covers; null until they are counted. */
  orders: number | null;
  startedAt: string;
  updatedAt: string;
  /** The plan the company had when it was started. */
  startedPlan: Plan;
  /** Seconds since it was started. */
  age: number;
}

const OPEN = "status IN ('building', 'confirming', 'waiting')";
const utc = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const COLUMNS = `report_id AS "reportId", created_by AS "createdBy", from_date::text AS "from", to_date::text AS "to", orders_in_range AS orders, started_plan AS "startedPlan", status, current_step AS "currentStep", summary, reason,
  ${utc("created_at")} AS "startedAt", ${utc("updated_at")} AS "updatedAt",
  extract(epoch FROM now() - created_at)::int AS age`;

/**
 * Records a new report (null), or returns the unfinished one for the same dates.
 * The unique index decides, even for two calls at once. "try again" is the rare
 * case that the other one finished in between: nothing was recorded.
 */
export async function recordReport(db: Db, orgId: string, input: DateRange & { reportId: string; userId: string; plan: Plan }): Promise<ReportRow | "try again" | null> {
  const inserted = await db.query(
    `INSERT INTO reports (org_id, report_id, created_by, from_date, to_date, started_plan) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (org_id, from_date, to_date) WHERE ${OPEN} DO NOTHING RETURNING report_id`,
    [orgId, input.reportId, input.userId, input.from, input.to, input.plan],
  );
  if (inserted.length > 0) return null;
  return (await findOpenReport(db, orgId, input)) ?? "try again";
}

/** The unfinished report for exactly these dates. */
export async function findOpenReport(db: Db, orgId: string, { from, to }: DateRange): Promise<ReportRow | null> {
  const [open] = await db.query<ReportRow>(`SELECT ${COLUMNS} FROM reports WHERE org_id = $1 AND from_date = $2 AND to_date = $3 AND ${OPEN}`, [orgId, from, to]);
  return open ?? null;
}

/** One report of the company, or its newest one. */
export async function findReport(db: Db, orgId: string, reportId?: string): Promise<ReportRow | null> {
  const [row] = await db.query<ReportRow>(
    `SELECT ${COLUMNS} FROM reports WHERE org_id = $1 AND ($2::uuid IS NULL OR report_id = $2::uuid) ORDER BY created_at DESC LIMIT 1`,
    [orgId, reportId ?? null],
  );
  return row ?? null;
}

const SET_STEP = "UPDATE reports SET current_step = $3, updated_at = now() WHERE org_id = $1 AND report_id = $2 AND status = 'building'";

/** The newest order there is now. Orders added while the report is being built stay out, so its pages belong together. */
export async function newestOrder(db: Db, orgId: string): Promise<number> {
  const [row] = await db.query<{ id: number }>("SELECT coalesce(max(order_id), 0)::float8 AS id FROM orders WHERE org_id = $1", [orgId]);
  return row.id;
}

/** Counts the orders the report will cover, for its progress and for the question below. */
export async function countOrders(db: Db, orgId: string, reportId: string, { from, to }: DateRange, upTo: number): Promise<number> {
  const [{ n }] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_date BETWEEN $2 AND $3 AND order_id <= $4", [orgId, from, to, upTo]);
  await db.query("UPDATE reports SET orders_in_range = $3, updated_at = now() WHERE org_id = $1 AND report_id = $2 AND status = 'building'", [orgId, reportId, n]);
  return n;
}

/** The report waits for the person who started it to confirm its size. */
export async function askAboutSize(db: Db, orgId: string, reportId: string): Promise<void> {
  await db.query("UPDATE reports SET status = 'confirming', current_step = 'Waiting for you to confirm the size', updated_at = now() WHERE org_id = $1 AND report_id = $2 AND status = 'building'", [orgId, reportId]);
}
export async function continueBuilding(db: Db, orgId: string, reportId: string): Promise<void> {
  await db.query("UPDATE reports SET status = 'building', current_step = 'Size confirmed', updated_at = now() WHERE org_id = $1 AND report_id = $2 AND status = 'confirming'", [orgId, reportId]);
}

// Postgres does the grouping, so a page of 500 orders costs the Worker almost
// no CPU and saves a small result. Only IDs leave the database here: the
// Workflow's saved state never holds a customer's or a product's name.
// The empty grouping always gives one row, so a page whose orders have no
// lines still says where the next page starts.
const PAGE = `
  WITH page AS (
    SELECT order_id, customer_id, to_char(order_date, 'YYYY-MM') AS month FROM orders
    WHERE org_id = $1 AND order_date BETWEEN $2 AND $3
      AND order_id > $4 AND order_id <= $5
    ORDER BY order_id LIMIT $6
  ), lines AS (
    SELECT p.order_id, p.customer_id, p.month, i.product_id, i.quantity, i.quantity * i.unit_price * 100 AS cents
    FROM page p JOIN order_items i ON i.org_id = $1 AND i.order_id = p.order_id
  )
  SELECT CASE WHEN grouping(month) = 0 THEN 'month' WHEN grouping(product_id) = 0 THEN 'product' WHEN grouping(customer_id) = 0 THEN 'customer' ELSE 'page' END AS kind,
         coalesce(month, product_id::text, customer_id::text) AS key,
         count(DISTINCT order_id)::int AS orders, sum(quantity)::int AS units, sum(cents)::float8 AS cents,
         (SELECT max(order_id) FROM page)::float8 AS "lastOrderId", (SELECT count(*) FROM page)::int AS "pageSize"
  FROM lines GROUP BY GROUPING SETS ((month), (product_id), (customer_id), ())`;

export async function readPage(db: Db, orgId: string, input: DateRange & { reportId: string; after: number; upTo: number; size: number; page: number; pages?: number }): Promise<PageTotals> {
  await db.query(SET_STEP, [orgId, input.reportId, `Reading orders, page ${input.page}${input.pages ? ` of ${input.pages}` : ""}`]);
  const rows = await db.query<Total & { kind: string; key: string; lastOrderId: number; pageSize: number }>(PAGE, [orgId, input.from, input.to, input.after, input.upTo, input.size]);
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
  await db.query("UPDATE reports SET summary = $3, status = 'waiting', current_step = 'Waiting for an admin''s approval', updated_at = now() WHERE org_id = $1 AND report_id = $2 AND status = 'building'", [
    orgId,
    reportId,
    JSON.stringify(summary),
  ]);
}

/** Publishes a report that is waiting. Returns the state it is in afterwards: a repeat finds it already published. */
export async function publishReport(db: Db, orgId: string, reportId: string, approvedBy: string): Promise<ReportStatus | null> {
  await db.query("UPDATE reports SET status = 'published', approved_by = $3, current_step = 'Done', finished_at = now(), updated_at = now() WHERE org_id = $1 AND report_id = $2 AND status = 'waiting'", [orgId, reportId, approvedBy]);
  return (await findReport(db, orgId, reportId))?.status ?? null;
}

export type EndStatus = "refused" | "expired" | "failed" | "cancelled";

/** Ends an unfinished report without publishing it, and says if it did. A finished one is left as it is. */
export async function endReport(db: Db, orgId: string, reportId: string, status: EndStatus, reason: string): Promise<boolean> {
  const ended = await db.query(`UPDATE reports SET status = $3, reason = $4, finished_at = now(), updated_at = now() WHERE org_id = $1 AND report_id = $2 AND ${OPEN} RETURNING report_id`, [orgId, reportId, status, reason]);
  return ended.length > 0;
}
