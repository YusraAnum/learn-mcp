// get_sales_summary: totals grouped by month, product or customer, plus a
// grand total. It reuses answer_business_question's LINES query (the
// company's order lines in the date range), so both tools count revenue the
// same way. A summary is a few rows, never the orders behind it.
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { LINES } from "./business-questions";
import type { SalesSummaryOutput } from "./sales-summary-output";
import { DATA_NOTICE, quotedCell } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { getSettings } from "./settings";

export { salesSummaryOutput } from "./sales-summary-output";
export type { SalesSummaryOutput } from "./sales-summary-output";

export const salesSummaryInput = z
  .object({
    groupBy: z
      .enum(["month", "product", "customer"])
      .describe("What to total by: month (latest months, oldest first), product or customer (biggest revenue first)."),
    from: z.iso.date().optional().describe("First order date to include, YYYY-MM-DD."),
    to: z.iso.date().optional().describe("Last order date to include, YYYY-MM-DD."),
    limit: z.number().int().min(1).max(24).default(12).describe("How many groups to return, 1 to 24 (default 12)."),
  })
  .refine((input) => !input.from || !input.to || input.from <= input.to, {
    message: "from must be on or before to.",
    path: ["from"],
  });
export type SalesSummaryInput = z.infer<typeof salesSummaryInput>;

// $1 company, $2 from, $3 to (inside LINES), $4 limit. groups counts every
// group before LIMIT, so the answer can say how many were left out.
const GROUP_SQL = {
  // The latest months: newest first here, turned oldest-first in code.
  month: `${LINES}
    SELECT to_char(order_date, 'YYYY-MM') AS label, count(DISTINCT order_id)::int AS orders,
           sum(quantity)::int AS units, round(sum(amount), 2)::float8 AS revenue,
           count(*) OVER ()::int AS groups
    FROM lines GROUP BY 1 ORDER BY 1 DESC LIMIT $4`,
  product: `${LINES}
    SELECT p.name AS label, count(DISTINCT l.order_id)::int AS orders,
           sum(l.quantity)::int AS units, round(sum(l.amount), 2)::float8 AS revenue,
           count(*) OVER ()::int AS groups
    FROM lines l
    JOIN products p ON p.org_id = $1 AND p.product_id = l.product_id
    GROUP BY p.product_id, p.name ORDER BY revenue DESC, label LIMIT $4`,
  customer: `${LINES}
    SELECT cu.name AS label, count(DISTINCT l.order_id)::int AS orders,
           sum(l.quantity)::int AS units, round(sum(l.amount), 2)::float8 AS revenue,
           count(*) OVER ()::int AS groups
    FROM lines l
    JOIN customers cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
    GROUP BY cu.customer_id, cu.name ORDER BY revenue DESC, label LIMIT $4`,
} as const;

const TOTAL_SQL = `${LINES}
  SELECT count(DISTINCT order_id)::int AS orders, coalesce(sum(quantity), 0)::int AS units,
         coalesce(round(sum(amount), 2), 0)::float8 AS revenue
  FROM lines`;

export interface SalesTotals {
  orders: number;
  units: number;
  revenue: number;
}
export type SalesGroup = SalesTotals & { label: string };
interface Range {
  from?: string;
  to?: string;
}
const parameters = (orgId: string, { from, to }: Range) => [orgId, from ?? null, to ?? null];

/** The totals per month, product or customer. The dashboard and the forecast use it too. */
export async function salesGroups(db: Db, orgId: string, input: Range & Pick<SalesSummaryInput, "groupBy" | "limit">): Promise<{ groups: SalesGroup[]; totalGroups: number }> {
  const rows = await db.query<SalesGroup & { groups: number }>(GROUP_SQL[input.groupBy], [...parameters(orgId, input), input.limit]);
  const groups = rows.map(({ label, orders, units, revenue }) => ({ label, orders, units, revenue }));
  if (input.groupBy === "month") groups.reverse();
  return { groups, totalGroups: rows[0]?.groups ?? 0 };
}

/** Everything sold in the range. */
export async function salesTotals(db: Db, orgId: string, range: Range): Promise<SalesTotals> {
  return (await db.query<SalesTotals & Record<string, unknown>>(TOTAL_SQL, parameters(orgId, range)))[0];
}

export async function getSalesSummary(db: Db, orgId: string, input: SalesSummaryInput): Promise<Omit<SalesSummaryOutput, "currency">> {
  const grouped = await salesGroups(db, orgId, input);
  return { groupBy: input.groupBy, from: input.from ?? null, to: input.to ?? null, ...grouped, grandTotal: await salesTotals(db, orgId, input) };
}

/** What the tool returns: the figures, and the currency they are in. */
export async function showSalesSummary(tenant: TenantContext, input: SalesSummaryInput): Promise<SalesSummaryOutput> {
  const [{ currency }, summary] = await Promise.all([getSettings(tenant), forTenant(tenant, (db) => getSalesSummary(db, tenant.orgId, input))]);
  return { currency, ...summary };
}

export function salesSummaryText(result: SalesSummaryOutput): string {
  if (result.grandTotal.orders === 0) return "No sales in this range for your company.";
  const range = result.from || result.to ? ` from ${result.from ?? "the start"} to ${result.to ?? "the latest order"}` : "";
  const rows = result.groups.map((g) => `| ${result.groupBy === "month" ? g.label : quotedCell(g.label)} | ${g.orders} | ${g.units} | ${g.revenue.toFixed(2)} |`).join("\n");
  const cut = result.totalGroups > result.groups.length ? `\nShowing ${result.groups.length} of ${result.totalGroups} ${result.groupBy}s.` : "";
  const t = result.grandTotal;
  return (
    `Sales by ${result.groupBy}${range}: ${t.orders} orders, ${t.units} units, revenue ${t.revenue.toFixed(2)} ${result.currency}.\n\n` +
    `| ${result.groupBy} | orders | units | revenue |\n| --- | --- | --- | --- |\n${rows}${cut}${result.groupBy === "month" ? "" : DATA_NOTICE}`
  );
}
