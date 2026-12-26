// The three tools that drive a yearly sales report: start_sales_report,
// get_report_status and approve_report. The work itself happens in the
// Workflow (src/reports/workflow.ts).
//
// Any member may start a report and read the company's reports: they can see
// the same sales through get_sales_summary. Only an admin may approve one.
import { z } from "zod";
import { forTenant } from "../db";
import { runIsDead, sendApproval, startRun } from "../reports/runs";
import { endReport, findReport, recordReport, reportSummary, type ReportRow } from "../reports/store";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, ToolInputError } from "./errors";

/** Asked when an admin approves, and again by the Workflow right before publishing. */
export const mayApproveReports = (role: string): boolean => role === "admin";

const STUCK_AFTER_SECONDS = 60;
const DEAD_RUN = "The report's run stopped before it finished, so nothing was published. Start the report again.";

export const startReportInput = z.object({
  year: z.number().int().min(1990).max(2100).describe("The calendar year to report on, such as 2025. Not a future year."),
});
export const startReportOutput = z.object({
  runId: z.string(),
  year: z.number().int(),
  /** True if an unfinished report for this year already existed, so nothing new was started. */
  alreadyStarted: z.boolean(),
});
export type StartReportOutput = z.infer<typeof startReportOutput>;

const runId = z.uuid().describe("The run ID from start_sales_report.");
export const reportStatusInput = z.object({ runId: runId.optional().describe("The run ID from start_sales_report. Leave out for the company's newest report.") });
export const reportStatusOutput = z.object({
  runId: z.string(),
  year: z.number().int(),
  startedAt: z.string(),
  state: z.enum(["building", "waiting_for_approval", "published", "refused", "expired", "failed"]),
  finished: z.boolean(),
  currentStep: z.string(),
  error: z.string().nullable(),
  report: reportSummary.nullable(),
});
export type ReportStatusOutput = z.infer<typeof reportStatusOutput>;

export const approveReportInput = z.object({ runId });
export const approveReportOutput = z.object({ runId: z.string(), year: z.number().int(), approvalSent: z.boolean() });
export type ApproveReportOutput = z.infer<typeof approveReportOutput>;

export async function startSalesReport(tenant: TenantContext, { year }: z.infer<typeof startReportInput>): Promise<StartReportOutput> {
  const thisYear = new Date().getUTCFullYear();
  if (year > thisYear) throw new ToolInputError(`${year} is in the future. Choose ${thisYear} or an earlier year.`);

  const reportId = crypto.randomUUID();
  const record = () => forTenant(tenant, (db) => recordReport(db, tenant.orgId, { reportId, userId: tenant.userId, year }), { write: true });
  let open = await record();
  // A report whose run died would block its year forever: end it, then try once more.
  if (open && open !== "try again" && open.age > STUCK_AFTER_SECONDS && (await runIsDead(open.reportId))) {
    const dead = open.reportId;
    await forTenant(tenant, (db) => endReport(db, tenant.orgId, dead, "failed", DEAD_RUN), { write: true });
    open = await record();
  }
  if (open === "try again") throw new ToolInputError(`Another ${year} report finished at this very moment, so nothing was started. Call start_sales_report again if you want a new one.`);
  if (open) return { runId: open.reportId, year, alreadyStarted: true };

  // Recorded first, so the run always finds its report.
  try {
    await startRun(tenant, reportId, year);
  } catch (error) {
    await forTenant(tenant, (db) => endReport(db, tenant.orgId, reportId, "failed", "The report could not be started."), { write: true });
    console.error(JSON.stringify({ event: "report_not_started", org: tenant.orgId, requestId: tenant.requestId, reportId, error: (error as Error).name }));
    throw new ToolInputError("The report couldn't be started just now. Please try again in a moment.");
  }
  return { runId: reportId, year, alreadyStarted: false };
}

/** Another company's report looks exactly like one that doesn't exist. */
async function requireReport(tenant: TenantContext, id?: string): Promise<ReportRow> {
  const report = await forTenant(tenant, (db) => findReport(db, tenant.orgId, id));
  if (!report) throw new ToolInputError(id ? "Your company has no report with that run ID. Leave the ID out to see the newest one." : "Your company has no reports yet. start_sales_report starts one.");
  return report;
}

export async function getReportStatus(tenant: TenantContext, input: z.infer<typeof reportStatusInput>): Promise<ReportStatusOutput> {
  let report = await requireReport(tenant, input.runId);
  // The table is the record, but a run that died couldn't write to it.
  const unfinished = report.status === "building" || report.status === "waiting";
  if (unfinished && report.age > STUCK_AFTER_SECONDS && (await runIsDead(report.reportId))) report = { ...report, status: "failed", reason: DEAD_RUN };
  return {
    runId: report.reportId,
    year: report.year,
    startedAt: report.startedAt,
    state: report.status === "waiting" ? "waiting_for_approval" : report.status,
    finished: report.status !== "building" && report.status !== "waiting",
    currentStep: report.currentStep,
    error: report.reason,
    report: report.summary,
  };
}

export async function approveReport(tenant: TenantContext, input: z.infer<typeof approveReportInput>): Promise<ApproveReportOutput> {
  requireAdmin(tenant, "approve_report");
  const { reportId, year, status, reason } = await requireReport(tenant, input.runId);
  if (status === "building") throw new ToolInputError("This report is still being built. Wait until get_report_status says waiting_for_approval, and show it to the user first.");
  if (status === "published") throw new ToolInputError("This report is already published. There is nothing left to approve.");
  if (status !== "waiting") throw new ToolInputError(`This report can't be approved any more: it is ${status}. ${reason ?? ""} Start a new one with start_sales_report.`);
  try {
    await sendApproval(tenant, reportId);
  } catch (error) {
    console.error(JSON.stringify({ event: "approval_not_sent", org: tenant.orgId, requestId: tenant.requestId, reportId, error: (error as Error).name }));
    throw new ToolInputError("The approval couldn't be delivered just now, so nothing was published. Check get_report_status, then try again.");
  }
  return { runId: reportId, year, approvalSent: true };
}

export function startReportText({ runId, year, alreadyStarted }: StartReportOutput): string {
  return alreadyStarted
    ? `A report for ${year} is already in progress, so nothing new was started. Its run ID is ${runId}: call get_report_status to see where it is.`
    : `The ${year} report has started. Its run ID is ${runId}. It is built in the background: call get_report_status with this ID in a few seconds.`;
}

export function reportStatusText(s: ReportStatusOutput): string {
  const head = `Report for ${s.year} (run ${s.runId}): ${s.state.replaceAll("_", " ")}.`;
  const next = {
    building: ` Current step: ${s.currentStep}. Check again in a few seconds.`,
    waiting_for_approval: " The draft is ready but NOT published. An admin of the company can publish it with approve_report.",
    published: "",
    refused: ` ${s.error}`,
    expired: ` ${s.error}`,
    failed: ` ${s.error}`,
  }[s.state];
  if (!s.report) return head + next;
  const { orders, units, revenue, topProducts, topCustomers } = s.report;
  const list = (lines: { label: string; revenue: number }[]) => lines.map((l) => `${l.label} ${l.revenue.toFixed(2)}`).join("; ") || "none";
  return `${head}${next}\n${orders} orders, ${units} units, revenue ${revenue.toFixed(2)}.\nTop products: ${list(topProducts)}.\nTop customers: ${list(topCustomers)}.`;
}

export function approveReportText({ runId, year }: ApproveReportOutput): string {
  return `The approval of the ${year} report was sent. It is published once the server has checked your role again: call get_report_status with ${runId} to confirm before you tell the user it is published.`;
}
