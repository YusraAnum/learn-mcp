// What show_sales_dashboard returns. In a file of its own because the dashboard
// (widgets/sales-dashboard) uses the same type and must not pull in server code.
import { z } from "zod";

/** The parts the model can put on the dashboard, in the order it names them. */
export const SECTIONS = ["kpis", "trend", "products", "customers"] as const;

const totals = z.object({ orders: z.number().int(), units: z.number().int(), revenue: z.number(), averageOrder: z.number().nullable() });
const group = z.object({ label: z.string(), orders: z.number().int(), units: z.number().int(), revenue: z.number() });
const ranking = z.object({ groups: z.array(group), totalGroups: z.number().int() });

export const dashboardOutput = z.object({
  from: z.string(),
  to: z.string(),
  /** True while the period isn't over, so a comparison with a full one is unfair. */
  unfinished: z.boolean(),
  currency: z.string(),
  sections: z.array(z.enum(SECTIONS)),
  totals,
  // A part that wasn't asked for is null.
  kpis: z
    .object({
      before: totals.extend({ from: z.string(), to: z.string() }),
      /** null: the company has set no target. monthsCounted is 0 while no full month of this period is over. */
      target: z.object({ monthly: z.number(), monthsReached: z.number().int(), monthsCounted: z.number().int() }).nullable(),
    })
    .nullable(),
  trend: z.array(group).nullable(),
  products: ranking.nullable(),
  customers: ranking.nullable(),
});
export type DashboardOutput = z.infer<typeof dashboardOutput>;
