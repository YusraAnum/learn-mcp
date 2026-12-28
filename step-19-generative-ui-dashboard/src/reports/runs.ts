// The only code that starts, signals or looks up a Workflow run. A run has no
// row-level security and its ID names no company, so callers must first find
// the report in the company's own database (src/reports/store.ts).
import { env } from "cloudflare:workers";
import { inSpan, whose } from "../observability/spans";
import { toEnvelope, type TenantEnvelope } from "../tenant/names";
import { ANSWER_EVENT, APPROVAL_EVENT, type ReportParams } from "./workflow";

const runs = () => (env as unknown as { SALES_REPORTS: Workflow<ReportParams> }).SALES_REPORTS;
const about = (tenant: TenantEnvelope, reportId: string) => ({ ...whose(tenant), "app.report_id": reportId });

/** The run gets the report's own ID, so a report can never have two. */
export async function startRun(tenant: TenantEnvelope, reportId: string): Promise<void> {
  await inSpan("workflow start", about(tenant, reportId), () => runs().create({ id: reportId, params: { tenant: toEnvelope(tenant), reportId } }));
}

export async function sendApproval(approver: TenantEnvelope, reportId: string): Promise<void> {
  await inSpan("workflow approve", about(approver, reportId), async () => {
    const run = await runs().get(reportId);
    await run.sendEvent({ type: APPROVAL_EVENT, payload: { approver: toEnvelope(approver) } });
  });
}

/** The starter's answer to the question about the report's size. */
export async function sendAnswer(from: TenantEnvelope, reportId: string, goAhead: boolean): Promise<void> {
  await inSpan("workflow answer", about(from, reportId), async () => {
    const run = await runs().get(reportId);
    await run.sendEvent({ type: ANSWER_EVENT, payload: { from: toEnvelope(from), goAhead } });
  });
}

/** Stops the run where it is. No later step of it runs. */
export async function stopRun(reportId: string): Promise<void> {
  await (await runs().get(reportId)).terminate();
}

/** True if Cloudflare says the run is over or never existed. If it can't be asked, false: we don't guess. */
export async function runIsDead(reportId: string): Promise<boolean> {
  try {
    const { status } = await (await runs().get(reportId)).status();
    return status === "errored" || status === "terminated";
  } catch (error) {
    return /not[_ ]found/i.test(error instanceof Error ? error.message : "");
  }
}
