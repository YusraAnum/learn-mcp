// The only code that starts, signals or looks up a Workflow run. A run has no
// row-level security and its ID names no company, so callers must first find
// the report in the company's own database (src/reports/store.ts).
import { env } from "cloudflare:workers";
import { toEnvelope, type TenantEnvelope } from "../tenant/names";
import { APPROVAL_EVENT, type ReportParams } from "./workflow";

const runs = () => (env as unknown as { SALES_REPORTS: Workflow<ReportParams> }).SALES_REPORTS;

/** The run gets the report's own ID, so a report can never have two. */
export async function startRun(tenant: TenantEnvelope, reportId: string, year: number): Promise<void> {
  await runs().create({ id: reportId, params: { tenant: toEnvelope(tenant), reportId, year } });
}

export async function sendApproval(approver: TenantEnvelope, reportId: string): Promise<void> {
  const run = await runs().get(reportId);
  await run.sendEvent({ type: APPROVAL_EVENT, payload: { approver: toEnvelope(approver) } });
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
