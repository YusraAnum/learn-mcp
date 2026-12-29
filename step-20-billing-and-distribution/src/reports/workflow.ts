// The generate_sales_report Workflow: one run builds one company's report,
// waits for an admin's approval, and publishes it. If the report covers more
// than a year, the run first waits for the person who started it to confirm.
//
// How it survives a crash: Cloudflare saves what each step.do returns. If the
// Worker dies or is redeployed, run() starts again from the top, but finished
// steps give back their saved result instead of running again. So:
// - code outside a step must do nothing but decide, from saved results;
// - a step that crashed half way does run again, so each is safe to repeat.
//
// Why each step is safe to repeat:
//   find the newest order   saves a count (and stops a run that has no report)
//   ask about the size      one update, only from "building"
//   take the answer         one update, only from "confirming"
//   read page N             reads the same fixed range; it also sets a label
//   add up the pages        arithmetic on saved results
//   save the report         one transaction, only from "building"
//   publish                 one transaction, only from "waiting"
//
// Nobody is signed in here. Every step asks who may act NOW (resumeTenant),
// because a run can wait for days while people are removed or demoted. It also
// asks what the company pays for now: a report started on a plan the company no
// longer has is not finished on it.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { isLowerPlan } from "../billing/plans";
import { forTenant, type Db } from "../db";
import { recordAudit } from "../security/audit";
import { resumeTenant, routeForRecords, type TenantContext } from "../tenant/context";
import { tenantEnvelopeSchema } from "../tenant/names";
import { mayApproveReports } from "../tools/reports";
import { askAboutSize, continueBuilding, countOrders, endReport, findReport, isLongerThanAYear, newestOrder, publishReport, readPage, saveReport, type EndStatus } from "./store";
import { addPages, type PageTotals } from "./totals";

export const reportParams = z.strictObject({ tenant: tenantEnvelopeSchema, reportId: z.uuid() });
export type ReportParams = z.infer<typeof reportParams>;

export const APPROVAL_EVENT = "report-approval";
export const approvalSchema = z.strictObject({ approver: tenantEnvelopeSchema });
export const ANSWER_EVENT = "report-size-answer";
export const answerSchema = z.strictObject({ from: tenantEnvelopeSchema, goAhead: z.boolean() });

const ORDERS_PER_PAGE = 500;
// The free plan allows 1,024 steps in a run. 1,000 pages is 500,000 orders.
const MAX_PAGES = 1_000;
const APPROVAL_TIMEOUT = "3 days";
// The question waits 3 days too, one hour at a time. In between, the run asks
// whether the person is still a member, so a report whose starter was removed
// ends within the hour, although nobody will ever answer it.
const HOURS_TO_ANSWER = 72;
// 10, 20, 40, 80 and 160 seconds: long enough for a database to wake or restart.
const RETRY: WorkflowStepConfig = { retries: { limit: 5, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" };

const STARTER_LEFT = "The person who started this report is no longer a member of the company.";
const PLAN_LOST = "Your company has a smaller plan now than when this report was started.";
const APPROVER_LOST = "The person who approved this report is no longer an admin of the company.";

type Outcome = { status: "published" | "refused" | "expired" | "cancelled" };
type StepResult<T> = { stopped: string } | { stopped: null; value: T };

/** Ends the run on purpose. Thrown between steps, never inside one, so it isn't retried. */
class RunEnded extends Error {
  constructor(readonly status: "refused" | "expired" | "cancelled", reason: string) {
    super(reason);
  }
}
/** Someone lost the right to the report. */
class RunRefused extends RunEnded {
  constructor(reason: string) {
    super("refused", `${reason} The report was not published.`);
  }
}

/** True if the company pays for less now than when the report was started. A missing report isn't our question. */
async function lostPlan(db: Db, tenant: TenantContext, reportId: string): Promise<boolean> {
  const report = await findReport(db, tenant.orgId, reportId);
  return report !== null && isLowerPlan(tenant.plan, report.startedPlan);
}

type AsStarter = <T>(name: string, work: (db: Db, tenant: TenantContext) => Promise<T>) => Promise<T>;

export class GenerateSalesReport extends WorkflowEntrypoint<unknown, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<Outcome> {
    const params = reportParams.safeParse(event.payload);
    if (!params.success) throw new NonRetryableError("These are not the parameters of a report.");
    const { tenant: envelope, reportId } = params.data;

    /** A step done for the person who started the report, if they may still act for the company and it still has the plan. */
    const asStarter: AsStarter = async <T>(name: string, work: (db: Db, tenant: TenantContext) => Promise<T>) => {
      const result = (await step.do(name, RETRY, async () => {
        const tenant = await resumeTenant(envelope);
        if (!tenant) return { stopped: STARTER_LEFT } as never;
        return (await forTenant(tenant, async (db): Promise<StepResult<T>> => {
          if (await lostPlan(db, tenant, reportId)) return { stopped: PLAN_LOST };
          return { stopped: null, value: await work(db, tenant) };
        }, { write: true })) as never;
      })) as StepResult<T>;
      if (result.stopped !== null) throw new RunRefused(result.stopped);
      return result.value;
    };
    /** The server's own record of how the run ended. It needs nobody's rights, because it publishes nothing. */
    const end = (status: EndStatus, reason: string) =>
      step.do(`record that it ${status === "refused" || status === "cancelled" ? `was ${status}` : status}`, RETRY, async () => {
        const records = await routeForRecords(envelope);
        await forTenant(records, (db) => endReport(db, envelope.orgId, reportId, status, reason), { write: true });
        await recordAudit(records, { ...envelope, action: `report.${status}`, outcome: status === "refused" ? "forbidden" : status === "failed" ? "failed" : "ok" });
        console.log(JSON.stringify({ event: `report_${status}`, org: envelope.orgId, requestId: envelope.requestId, reportId }));
      });

    try {
      const { from, to, upTo, orders } = await asStarter("find the newest order", async (db, tenant) => {
        // Without its report in this company's database, the run has nothing to do.
        const report = await findReport(db, tenant.orgId, reportId);
        if (!report) throw new NonRetryableError("This company has no such report.");
        const range = { from: report.from, to: report.to };
        const upTo = await newestOrder(db, tenant.orgId);
        return { ...range, upTo, orders: await countOrders(db, tenant.orgId, reportId, range, upTo) };
      });
      if (orders > 0 && isLongerThanAYear({ from, to })) await this.confirmSize(step, params.data, asStarter);

      const pages: PageTotals[] = [];
      for (let after: number | null = 0; after !== null; after = pages[pages.length - 1].lastOrderId) {
        const page = pages.length + 1;
        if (page > MAX_PAGES) throw new NonRetryableError("Too many orders for one report.");
        const start = after;
        pages.push(await asStarter(`read page ${page}`, (db, tenant) => readPage(db, tenant.orgId, { reportId, from, to, after: start, upTo, size: ORDERS_PER_PAGE, page, pages: Math.max(1, Math.ceil(orders / ORDERS_PER_PAGE)) })));
      }
      const totals = await step.do("add up the pages", async () => addPages(pages));
      await asStarter("save the report", (db, tenant) => saveReport(db, tenant.orgId, reportId, totals));

      let approval;
      try {
        // The run leaves memory here and costs nothing while it waits.
        approval = await step.waitForEvent<z.infer<typeof approvalSchema>>("wait for approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      } catch {
        throw new RunEnded("expired", "No admin approved this report within 3 days, so it was not published.");
      }
      return await this.publish(step, params.data, approval.payload);
    } catch (error) {
      if (error instanceof RunEnded) {
        await end(error.status, error.message);
        return { status: error.status };
      }
      // A step ran out of tries. Record it for the user, then let the run fail,
      // so it also shows as errored in Cloudflare.
      await end("failed", "A step of this report kept failing, so it was stopped and nothing was published. Start the report again.");
      throw error;
    }
  }

  /** Waits for the starter's yes. A no, silence, or losing the right to answer ends the run. */
  private async confirmSize(step: WorkflowStep, { tenant: envelope, reportId }: ReportParams, asStarter: AsStarter): Promise<void> {
    await asStarter("ask about the size", (db, tenant) => askAboutSize(db, tenant.orgId, reportId));
    for (let hour = 1; hour <= HOURS_TO_ANSWER; hour++) {
      let payload: unknown = null;
      try {
        payload = (await step.waitForEvent(`wait for the answer, hour ${hour}`, { type: ANSWER_EVENT, timeout: "1 hour" })).payload;
      } catch {
        // No answer this hour. The step below still asks whether they may act.
      }
      const goAhead = await asStarter(`take the answer, hour ${hour}`, async (db, tenant) => {
        const answer = answerSchema.safeParse(payload);
        // Only our own code sends this event, after checking who answers. Still checked, not assumed.
        if (!answer.success || answer.data.from.orgId !== envelope.orgId || answer.data.from.userId !== envelope.userId) return null;
        if (answer.data.goAhead) await continueBuilding(db, tenant.orgId, reportId);
        return answer.data.goAhead;
      });
      if (goAhead) return;
      if (goAhead === false) throw new RunEnded("cancelled", "You chose not to build this report.");
    }
    throw new RunEnded("expired", "Nobody confirmed the size of this report within 3 days, so it was not built.");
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
      const status = await forTenant(approver, async (db) => ((await lostPlan(db, approver, reportId)) ? null : publishReport(db, approver.orgId, reportId, approver.userId)), { write: true });
      if (status === null) return PLAN_LOST;
      if (status !== "published") throw new NonRetryableError(`The report is ${status}, not waiting for approval.`);
      await recordAudit(approver, { userId: approver.userId, requestId: approver.requestId, action: "report.published", outcome: "ok" });
      console.log(JSON.stringify({ event: "report_published", org: envelope.orgId, requestId: approver.requestId, reportId }));
      return null;
    });
    if (refused) throw new RunRefused(refused);
    return { status: "published" };
  }
}
