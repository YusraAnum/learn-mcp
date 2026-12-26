// The generate_sales_report Workflow: one run builds one company's report for
// one year, waits for an admin's approval, and publishes it.
//
// How it survives a crash: Cloudflare saves what each step.do returns. If the
// Worker dies or is redeployed, run() starts again from the top, but finished
// steps give back their saved result instead of running again. So:
// - code outside a step must do nothing but decide, from saved results;
// - a step that crashed half way does run again, so each is safe to repeat.
//
// Why each step is safe to repeat:
//   find the newest order   only reads (and stops a run that has no report)
//   read page N             reads the same fixed range; it also sets a label
//   add up the pages        arithmetic on saved results
//   save the report         one transaction, only from "building"
//   publish                 one transaction, only from "waiting"
//
// Nobody is signed in here. Every step asks who may act NOW (resumeTenant),
// because a run can wait for days while people are removed or demoted.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { resumeTenant, routeForRecords, type TenantContext } from "../tenant/context";
import { tenantEnvelopeSchema } from "../tenant/names";
import { mayApproveReports } from "../tools/reports";
import { endReport, findReport, newestOrder, publishReport, readPage, saveReport } from "./store";
import { addPages, type PageTotals } from "./totals";

export const reportParams = z.strictObject({ tenant: tenantEnvelopeSchema, reportId: z.uuid(), year: z.number().int() });
export type ReportParams = z.infer<typeof reportParams>;

export const APPROVAL_EVENT = "report-approval";
export const approvalSchema = z.strictObject({ approver: tenantEnvelopeSchema });

const ORDERS_PER_PAGE = 500;
// The free plan allows 1,024 steps in a run. 1,000 pages is 500,000 orders.
const MAX_PAGES = 1_000;
const APPROVAL_TIMEOUT = "3 days";
// 10, 20, 40, 80 and 160 seconds: long enough for a database to wake or restart.
const RETRY: WorkflowStepConfig = { retries: { limit: 5, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" };

const STARTER_LEFT = "The person who started this report is no longer a member of the company.";
const APPROVER_LOST = "The person who approved this report is no longer an admin of the company.";

type Outcome = { status: "published" | "refused" | "expired" };
type StepResult<T> = { left: true } | { left: false; value: T };

/** The run must end because someone lost the right to it. Thrown between steps, never inside one, so it isn't retried. */
class RunRefused extends Error {}

export class GenerateSalesReport extends WorkflowEntrypoint<unknown, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<Outcome> {
    const params = reportParams.safeParse(event.payload);
    if (!params.success) throw new NonRetryableError("These are not the parameters of a report.");
    const { tenant: envelope, reportId, year } = params.data;

    /** A step done for the person who started the report, if they may still act for the company. */
    const asStarter = async <T>(name: string, work: (db: Db, tenant: TenantContext) => Promise<T>): Promise<T> => {
      const result = (await step.do(name, RETRY, async () => {
        const tenant = await resumeTenant(envelope);
        return (tenant ? { left: false, value: await forTenant(tenant, (db) => work(db, tenant), { write: true }) } : { left: true }) as never;
      })) as StepResult<T>;
      if (result.left) throw new RunRefused(STARTER_LEFT);
      return result.value;
    };
    /** The server's own record of how the run ended. It needs nobody's rights, because it publishes nothing. */
    const end = (status: "refused" | "expired" | "failed", reason: string) =>
      step.do(`record that it ${status === "refused" ? "was refused" : status}`, RETRY, async () => {
        await forTenant(await routeForRecords(envelope), (db) => endReport(db, envelope.orgId, reportId, status, reason), { write: true });
        console.log(JSON.stringify({ event: `report_${status}`, org: envelope.orgId, requestId: envelope.requestId, reportId }));
      });

    try {
      const upTo = await asStarter("find the newest order", async (db, tenant) => {
        // Without its report in this company's database, the run has nothing to do.
        if (!(await findReport(db, tenant.orgId, reportId))) throw new NonRetryableError("This company has no such report.");
        return newestOrder(db, tenant.orgId);
      });
      const pages: PageTotals[] = [];
      for (let after: number | null = 0; after !== null; after = pages[pages.length - 1].lastOrderId) {
        const page = pages.length + 1;
        if (page > MAX_PAGES) throw new NonRetryableError("Too many orders for one report.");
        const from = after;
        pages.push(await asStarter(`read page ${page}`, (db, tenant) => readPage(db, tenant.orgId, { reportId, year, after: from, upTo, size: ORDERS_PER_PAGE, page })));
      }
      const totals = await step.do("add up the pages", async () => addPages(pages));
      await asStarter("save the report", (db, tenant) => saveReport(db, tenant.orgId, reportId, totals));

      let approval;
      try {
        // The run leaves memory here and costs nothing while it waits.
        approval = await step.waitForEvent<z.infer<typeof approvalSchema>>("wait for approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      } catch {
        await end("expired", "No admin approved this report within 3 days, so it was not published.");
        return { status: "expired" };
      }
      return await this.publish(step, params.data, approval.payload);
    } catch (error) {
      if (error instanceof RunRefused) {
        await end("refused", `${error.message} The report was not published.`);
        return { status: "refused" };
      }
      // A step ran out of tries. Record it for the user, then let the run fail,
      // so it also shows as errored in Cloudflare.
      await end("failed", "A step of this report kept failing, so it was stopped and nothing was published. Start the report again.");
      throw error;
    }
  }

  /**
   * One step, so the check and the write can't be split by a wait or a crash:
   * every try asks again whether both people still have their rights.
   */
  private async publish(step: WorkflowStep, { tenant: envelope, reportId }: ReportParams, payload: unknown): Promise<Outcome> {
    const refused = await step.do("publish", RETRY, async () => {
      const approval = approvalSchema.safeParse(payload);
      // Only our own tool sends this event, but the company is still checked, not assumed.
      if (!approval.success || approval.data.approver.orgId !== envelope.orgId) return "The approval didn't come from this company.";
      const [starter, approver] = await Promise.all([resumeTenant(envelope), resumeTenant(approval.data.approver)]);
      if (!approver || !mayApproveReports(approver.role)) return APPROVER_LOST;
      if (!starter) return STARTER_LEFT;
      const status = await forTenant(approver, (db) => publishReport(db, approver.orgId, reportId, approver.userId), { write: true });
      if (status !== "published") throw new NonRetryableError(`The report is ${status ?? "missing"}, not waiting for approval.`);
      console.log(JSON.stringify({ event: "report_published", org: envelope.orgId, requestId: approver.requestId, reportId }));
      return null;
    });
    if (refused) throw new RunRefused(refused);
    return { status: "published" };
  }
}
