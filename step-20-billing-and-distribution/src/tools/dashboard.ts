// show_sales_dashboard: one screen, made of the parts the model picks for the
// question. The model chooses dates and parts; every figure is worked out here,
// with the same queries as get_sales_summary, so the two never disagree.
import { z } from "zod";
import { forTenant } from "../db";
import { DATA_NOTICE, quotedCell } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { SECTIONS, type DashboardOutput } from "./dashboard-output";
import { addMonths, firstDay, lastDay, monthsIn, periodBefore, todayUtc } from "./periods";
import { readPlaybook } from "./playbook";
import { salesGroups, salesTotals, type SalesGroup, type SalesTotals } from "./sales-summary";
import { getSettings } from "./settings";

export { dashboardOutput } from "./dashboard-output";

const MAX_MONTHS = 24;
const TOP = 5;

export const dashboardInput = z
  .object({
    from: z.iso.date().describe("First day of the period, YYYY-MM-DD. For a quarter or a month, its first day."),
    to: z.iso.date().describe("Last day of the period, YYYY-MM-DD. For a quarter or a month, its last day."),
    sections: z
      .array(z.enum(SECTIONS))
      .min(1)
      .max(SECTIONS.length)
      .default(["kpis", "trend"])
      .describe(
        "The parts to show, most important first. kpis: cards with revenue, orders, units and average order, each against the period before, and the sales target. trend: revenue per month. products: the 5 products with the most revenue. customers: the 5 customers with the most revenue. Pick only what the question needs.",
      ),
  })
  .refine((input) => input.from <= input.to, { message: "from must be on or before to.", path: ["from"] })
  .refine((input) => monthsIn(input.from, input.to).length <= MAX_MONTHS, { message: `A dashboard covers up to ${MAX_MONTHS} months. Choose a shorter period.`, path: ["to"] })
  .refine((input) => new Set(input.sections).size === input.sections.length, { message: "Name each part once.", path: ["sections"] });
export type DashboardInput = z.infer<typeof dashboardInput>;

const withAverage = (t: SalesTotals) => ({ ...t, averageOrder: t.orders ? Math.round((t.revenue / t.orders) * 100) / 100 : null });

export async function showDashboard(tenant: TenantContext, input: DashboardInput, today = todayUtc()): Promise<DashboardOutput> {
  const { from, to, sections } = input;
  const wants = (section: (typeof SECTIONS)[number]) => sections.includes(section);
  const { currency } = await getSettings(tenant);

  return forTenant(tenant, async (db) => {
    const now = await salesTotals(db, tenant.orgId, { from, to });
    const byMonth = wants("kpis") || wants("trend") ? (await salesGroups(db, tenant.orgId, { groupBy: "month", from, to, limit: MAX_MONTHS })).groups : [];
    const known = new Map(byMonth.map((month) => [month.label, month]));
    const month = (label: string): SalesGroup => known.get(label) ?? { label, orders: 0, units: 0, revenue: 0 };

    let kpis: DashboardOutput["kpis"] = null;
    if (wants("kpis")) {
      const previous = periodBefore(from, to);
      const before = withAverage(await salesTotals(db, tenant.orgId, previous));
      const monthly = (await readPlaybook(db, tenant.orgId))?.monthlySalesTarget ?? null;
      // The target is per month, so only full months that are over can be judged.
      const counted = monthsIn(from, to).filter((label) => firstDay(label) >= from && lastDay(label) <= to && lastDay(label) < today);
      const target = monthly === null ? null : { monthly, monthsReached: counted.filter((label) => month(label).revenue >= monthly).length, monthsCounted: counted.length };
      kpis = { before: { ...previous, ...before }, target };
    }
    const top = (groupBy: "product" | "customer") => salesGroups(db, tenant.orgId, { groupBy, from, to, limit: TOP });
    // Months still to come aren't months without sales, unless an order is already dated there.
    const shown = monthsIn(from, to).filter((label) => label < addMonths(today.slice(0, 7), 1) || known.has(label));
    return {
      from,
      to,
      unfinished: to >= today,
      currency,
      sections,
      totals: withAverage(now),
      kpis,
      trend: wants("trend") ? shown.map(month) : null,
      products: wants("products") ? await top("product") : null,
      customers: wants("customers") ? await top("customer") : null,
    };
  });
}

/** "+12.5%", or words when there is nothing to divide by. */
export function changeText(now: number, before: number): string {
  if (before === 0) return now === 0 ? "no change" : "none in the period before";
  const percent = ((now - before) / before) * 100;
  return `${percent > 0 ? "+" : ""}${percent.toFixed(1)}%`;
}

export function dashboardText(d: DashboardOutput): string {
  if (d.totals.orders === 0) return `No sales from ${d.from} to ${d.to} for your company.`;
  const parts = [`On the user's screen: sales from ${d.from} to ${d.to}, in ${d.currency}${d.unfinished ? " (this period isn't over yet: say \"so far\")" : ""}. Revenue ${d.totals.revenue.toFixed(2)}, ${d.totals.orders} orders, ${d.totals.units} units, average order ${d.totals.averageOrder!.toFixed(2)}.`];
  if (d.kpis) {
    const { before, target } = d.kpis;
    parts.push(`The period before (${before.from} to ${before.to}): revenue ${before.revenue.toFixed(2)}, ${before.orders} orders. Change in revenue: ${changeText(d.totals.revenue, before.revenue)}.`);
    parts.push(
      !target ? "The company has set no monthly sales target."
      : target.monthsCounted === 0 ? `The sales target is ${target.monthly.toFixed(2)} a month. No full month of this period is over, so it is too early to say whether it was reached.`
      : `Sales target of ${target.monthly.toFixed(2)} a month: reached in ${target.monthsReached} of ${target.monthsCounted} finished months.`,
    );
  }
  const table = (name: string, groups: SalesGroup[], own: boolean) =>
    `| ${name} | orders | units | revenue |\n| --- | --- | --- | --- |\n${groups.map((g) => `| ${own ? g.label : quotedCell(g.label)} | ${g.orders} | ${g.units} | ${g.revenue.toFixed(2)} |`).join("\n")}`;
  if (d.trend) parts.push(table("month", d.trend, true));
  if (d.products) parts.push(`${table("product", d.products.groups, false)}\nTop ${d.products.groups.length} of ${d.products.totalGroups} products.`);
  if (d.customers) parts.push(`${table("customer", d.customers.groups, false)}\nTop ${d.customers.groups.length} of ${d.customers.totalGroups} customers.`);
  return parts.join("\n\n") + (d.products || d.customers ? DATA_NOTICE : "");
}
