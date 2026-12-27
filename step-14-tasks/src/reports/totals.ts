// Adds up the pages of a report. Plain arithmetic, no database: the same pages
// always give the same totals, whatever order they come in.
//
// Money is counted in whole cents, because adding many decimals drifts.

export interface Total {
  orders: number;
  units: number;
  cents: number;
}
/** One page of orders, already grouped by Postgres. Keys are "2025-03" or a product or customer ID. */
export interface PageTotals {
  lastOrderId: number | null;
  byMonth: (Total & { key: string })[];
  byProduct: (Total & { key: string })[];
  byCustomer: (Total & { key: string })[];
}
export type YearTotals = { total: Total; byMonth: (Total & { key: string })[]; topProducts: (Total & { key: string })[]; topCustomers: (Total & { key: string })[] };

export const TOP = 5;

function add(groups: (Total & { key: string })[]): (Total & { key: string })[] {
  const sums = new Map<string, Total & { key: string }>();
  for (const { key, orders, units, cents } of groups) {
    const sum = sums.get(key) ?? { key, orders: 0, units: 0, cents: 0 };
    sums.set(key, { key, orders: sum.orders + orders, units: sum.units + units, cents: sum.cents + cents });
  }
  return [...sums.values()];
}

const largestFirst = (a: Total & { key: string }, b: Total & { key: string }) => b.cents - a.cents || a.key.localeCompare(b.key);

/** An order is on one page only and has one month and one customer, so counting orders per page and adding is exact. */
export function addPages(pages: PageTotals[]): YearTotals {
  const byMonth = add(pages.flatMap((p) => p.byMonth)).sort((a, b) => a.key.localeCompare(b.key));
  const total = byMonth.reduce((sum, m) => ({ orders: sum.orders + m.orders, units: sum.units + m.units, cents: sum.cents + m.cents }), { orders: 0, units: 0, cents: 0 });
  return {
    total,
    byMonth,
    topProducts: add(pages.flatMap((p) => p.byProduct)).sort(largestFirst).slice(0, TOP),
    topCustomers: add(pages.flatMap((p) => p.byCustomer)).sort(largestFirst).slice(0, TOP),
  };
}
