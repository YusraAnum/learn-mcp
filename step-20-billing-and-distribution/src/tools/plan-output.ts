// The shape of get_my_plan's answer, apart from the tool, so that the screen can
// import it without any server code.
import { z } from "zod";

export const myPlanOutput = z.object({
  plan: z.enum(["free", "pro", "team"]),
  planName: z.string(),
  /** Calls the whole company made this month, and how many the plan has. */
  used: z.number().int(),
  limit: z.number().int(),
  left: z.number().int(),
  /** The day the count starts again, as YYYY-MM-DD. */
  resetsOn: z.string(),
  status: z.enum(["none", "active", "past_due", "unpaid", "ended"]),
  renewsOn: z.string().nullable(),
  /** Set when the plan was cancelled but is paid until this day. */
  endsOn: z.string().nullable(),
  bigReportCalls: z.number().int(),
  /** Empty, and null, where this server may not show plans. */
  plans: z.array(z.object({ plan: z.enum(["free", "pro", "team"]), name: z.string(), dollarsPerMonth: z.number(), callsPerMonth: z.number().int() })),
  plansUrl: z.string().nullable(),
  /** True for an admin: only they can change the plan. */
  canChange: z.boolean(),
});
export type MyPlanOutput = z.infer<typeof myPlanOutput>;
