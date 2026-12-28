// What get_sales_summary returns. In a file of its own because the sales chart
// (widgets/sales-chart) uses the same type and must not pull in server code.
import { z } from "zod";

const totals = z.object({ orders: z.number().int(), units: z.number().int(), revenue: z.number() });

export const salesSummaryOutput = z.object({
  currency: z.string(),
  groupBy: z.enum(["month", "product", "customer"]),
  from: z.string().nullable(),
  to: z.string().nullable(),
  groups: z.array(totals.extend({ label: z.string() })),
  totalGroups: z.number().int(),
  grandTotal: totals,
});
export type SalesSummaryOutput = z.infer<typeof salesSummaryOutput>;
