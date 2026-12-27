// The shape of a report's status, in its own file so the TaskStatus screen can
// use the type without pulling the server's code into its bundle.
import { z } from "zod";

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

export const reportStatusOutput = z.object({
  runId: z.string(),
  from: z.string(),
  to: z.string(),
  startedAt: z.string(),
  state: z.enum(["building", "waiting_for_confirmation", "waiting_for_approval", "published", "refused", "expired", "failed", "cancelled"]),
  finished: z.boolean(),
  currentStep: z.string(),
  /** Asked of the person who started it, while the state is waiting_for_confirmation. */
  question: z.string().nullable(),
  error: z.string().nullable(),
  report: reportSummary.nullable(),
});
export type ReportStatusOutput = z.infer<typeof reportStatusOutput>;
