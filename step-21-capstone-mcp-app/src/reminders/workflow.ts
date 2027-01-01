// Waiting for the supplier: one run for each approved order. It sleeps until the
// morning after the expected day, looks at the order, and if something is still
// to come it refreshes the alerts. Then it sleeps again.
//
// It decides nothing about alerts itself. The rule is in src/tools/alert-rules.ts,
// and every change to the stock follows the same one. So a run that wakes late, or
// twice, or after somebody recorded a sale, makes no second alert.
//
// How it survives a crash: Cloudflare saves what each step.do returns, so run()
// can start again from the top. A step that stopped half way runs again, and each
// is safe to repeat: one reads, and one is a single transaction.
//
// It acts for the shop, not for a person. The manager who approved the order may
// have left by then, and the shop still wants to know. So it can do very little:
// read this one order, and refresh the company's alerts. It sends nothing, and the
// audit log names it "system".
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { recordAudit } from "../security/audit";
import { companyRoute } from "../tenant/context";
import { tenantEnvelopeSchema } from "../tenant/names";
import { writeStock } from "../tools/stock-write";
import { MAX_MORNINGS, morning } from "./schedule";

export const reminderParams = z.strictObject({ tenant: tenantEnvelopeSchema, order: z.number().int().positive() });
export type ReminderParams = z.infer<typeof reminderParams>;

const SYSTEM = "system";
// 30 seconds, 1, 2, 4 ... minutes: over an hour for a database to come back.
const RETRY: WorkflowStepConfig = { retries: { limit: 7, delay: "30 seconds", backoff: "exponential" }, timeout: "1 minute" };

/** The day the goods were promised for, while some are still to come. null: nothing to wait for. */
async function waitingSince(db: Db, orgId: string, order: number): Promise<string | null> {
  const [row] = await db.query<{ expectedOn: string | null }>(
    `SELECT expected_on::text AS "expectedOn" FROM purchase_orders WHERE org_id = $1 AND order_number = $2 AND status IN ('approved', 'partially_received')`, [orgId, order]);
  return row?.expectedOn ?? null;
}

export class DeliveryReminder extends WorkflowEntrypoint<unknown, ReminderParams> {
  async run(event: Readonly<WorkflowEvent<ReminderParams>>, step: WorkflowStep): Promise<{ mornings: number }> {
    const params = reminderParams.safeParse(event.payload);
    if (!params.success) throw new NonRetryableError("These are not the parameters of a reminder.");
    const { tenant: { orgId, requestId }, order } = params.data;

    const expectedOn = await step.do("read the expected day", RETRY, async () => {
      return forTenant(await companyRoute(params.data.tenant), (db) => waitingSince(db, orgId, order));
    });
    if (expectedOn === null) return { mornings: 0 };

    for (let n = 0; n < MAX_MORNINGS; n++) {
      // The run leaves memory here and costs nothing while it sleeps.
      // Cloudflare refuses a time that has passed, for example after a long outage: then look at once.
      await step.sleepUntil(`sleep until morning ${n + 1}`, new Date(Math.max(morning(expectedOn, n).getTime(), Date.now() + 1_000)));
      let waiting = true;
      try {
        waiting = await step.do(`look at the order, morning ${n + 1}`, RETRY, async () => {
          const company = await companyRoute(params.data.tenant);
          if ((await forTenant(company, (db) => waitingSince(db, orgId, order))) === null) return false;
          // writeStock refreshes the alerts after its work. There is no other work.
          const raised = await writeStock({ ...company, userId: SYSTEM }, async (_db, alerts) => alerts());
          if (raised.some((a) => a.kind === "order_late" && a.subject === order)) {
            await recordAudit(company, { userId: SYSTEM, requestId, action: "delivery.remind", outcome: "ok" });
          }
          return true;
        });
      } catch (error) {
        // All tries failed. The next morning is still worth waiting for, and the next change in the shop makes the alert too.
        console.error(JSON.stringify({ event: "reminder_failed", org: orgId, requestId, order, error: (error as Error).name }));
      }
      if (!waiting) return { mornings: n + 1 };
    }
    return { mornings: MAX_MORNINGS };
  }
}
