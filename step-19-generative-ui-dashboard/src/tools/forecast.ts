// get_sales_forecast: a plain estimate, and honest about it. The average of the
// last three finished months, the same for each month ahead. With a year or so of
// data, a cleverer method would only look more certain than it is.
import { z } from "zod";
import { forTenant } from "../db";
import type { TenantContext } from "../tenant/context";
import type { ForecastOutput } from "./forecast-output";
import { addMonths, lastDay, monthsIn, todayUtc } from "./periods";
import { salesGroups } from "./sales-summary";
import { getSettings } from "./settings";

export { forecastOutput } from "./forecast-output";

const BASIS_MONTHS = 3;
const HISTORY_MONTHS = 6;

export const forecastInput = z.object({
  months: z.number().int().min(1).max(3).default(1).describe("How many months ahead to estimate, 1 to 3, starting with next month. Default 1."),
});

export async function getForecast(tenant: TenantContext, { months }: z.infer<typeof forecastInput>, today = todayUtc()): Promise<ForecastOutput> {
  const thisMonth = today.slice(0, 7);
  const lastFinished = addMonths(thisMonth, -1);
  const { currency } = await getSettings(tenant);
  const { groups } = await forTenant(tenant, (db) => salesGroups(db, tenant.orgId, { groupBy: "month", to: lastDay(lastFinished), limit: 24 }));

  // From the first month with a sale: before that the company may not have been selling here.
  const known = new Map(groups.map((group) => [group.label, group.revenue]));
  const finished = groups.length ? monthsIn(groups[0].label, lastFinished).map((label) => ({ label, revenue: known.get(label) ?? 0 })) : [];
  const history = finished.slice(-HISTORY_MONTHS);
  if (finished.length < BASIS_MONTHS) {
    return { currency, history, basis: [], estimate: [], low: null, high: null, note: `No estimate: it needs ${BASIS_MONTHS} finished months of sales, and there ${finished.length === 1 ? "is" : "are"} ${finished.length}.` };
  }
  const basis = finished.slice(-BASIS_MONTHS);
  const revenues = basis.map((month) => month.revenue);
  const average = Math.round((revenues.reduce((sum, revenue) => sum + revenue, 0) / BASIS_MONTHS) * 100) / 100;
  return {
    currency,
    history,
    basis,
    estimate: Array.from({ length: months }, (_, i) => ({ label: addMonths(thisMonth, i + 1), revenue: average })),
    low: Math.min(...revenues),
    high: Math.max(...revenues),
    note: `An estimate, not a promise: the average of the last ${BASIS_MONTHS} finished months (${basis[0].label} to ${lastFinished}). It knows nothing of seasons, new customers or this month's sales so far.`,
  };
}

export function forecastText(f: ForecastOutput): string {
  if (f.estimate.length === 0) return `${f.note} Don't make up a figure.`;
  const rows = (list: { label: string; revenue: number }[]) => list.map((m) => `${m.label}: ${m.revenue.toFixed(2)}`).join("; ");
  return `Estimated revenue in ${f.currency}: ${rows(f.estimate)}. ${f.note} Those months were ${rows(f.basis)}. Always call it an estimate, and say how it was worked out.`;
}
