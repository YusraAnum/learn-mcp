// The tools that drive a sales report. The work itself happens in the Workflow
// (src/reports/workflow.ts).
//
// Two ways in: generate_sales_report, for any dates, is followed as an MCP task
// where the client can (src/tasks/). start_sales_report and get_report_status
// need nothing but plain tools, so they work in every client.
//
// Any member may start a report and read the company's reports: they can see
// the same sales through get_sales_summary. Only the person who started one may
// confirm its size, only they or an admin may cancel it, and only an admin may
// approve it.
import { z } from "zod";
import { BIG_REPORT_CALLS, count, monthOf, PLANS } from "../billing/plans";
import { PlanLimitError, requireRoom, spend } from "../billing/usage";
import { forTenant } from "../db";
import { runIsDead, sendAnswer, sendApproval, startRun, stopRun } from "../reports/runs";
import { calendarYear, endReport, findOpenReport, findReport, isAYearOrMore, isLongerThan, recordReport, type DateRange, type ReportRow } from "../reports/store";
import { confirmationToken, type Question } from "../security/question";
import { DATA_NOTICE, quoted } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, ToolInputError } from "./errors";
import type { ReportStatusOutput } from "./reports-output";

/** Asked when an admin approves, and again by the Workflow right before publishing. */
export const mayApproveReports = (role: string): boolean => role === "admin";

const STUCK_AFTER_SECONDS = 60;
const MAX_YEARS = 10;
const DEAD_RUN = "The report's run stopped before it finished, so nothing was published. Start the report again.";

export const startReportInput = z.object({
  year: z.number().int().min(1990).max(2100).describe("The calendar year to report on, such as 2025. Not a future year."),
  confirmationToken,
});
export const startReportOutput = z.object({
  runId: z.string(),
  year: z.number().int(),
  /** True if an unfinished report for this year already existed, so nothing new was started. */
  alreadyStarted: z.boolean(),
});
export type StartReportOutput = z.infer<typeof startReportOutput>;

export const generateReportInput = z.object({
  from: z.iso.date().describe("First day the report covers, as YYYY-MM-DD. Not in the future."),
  to: z.iso.date().describe(`Last day it covers, as YYYY-MM-DD. Not in the future, and at most ${MAX_YEARS} years after from.`),
  confirmationToken,
});

const runId = z.uuid().describe("The run ID of the report.");
export const reportStatusInput = z.object({ runId: runId.optional().describe("The run ID of the report. Leave out for the company's newest report.") });
export const approveReportInput = z.object({ runId, confirmationToken });
export const approveReportOutput = z.object({ runId: z.string(), from: z.string(), to: z.string(), approvalSent: z.boolean() });
export type ApproveReportOutput = z.infer<typeof approveReportOutput>;

export const decideReportInput = z.object({
  runId,
  decision: z.enum(["continue", "cancel"]).describe("continue: build it, although it covers more than a year. cancel: stop it."),
  confirmationToken,
});
export const decideReportOutput = z.object({ runId: z.string(), decision: z.enum(["continue", "cancel"]) });
export type DecideReportOutput = z.infer<typeof decideReportOutput>;

/**
 * What a report of a year or more costs, asked before it is started. Null when it
 * costs no more than any other call: a shorter one, or one already being built.
 */
async function costQuestion(tenant: TenantContext, range: DateRange): Promise<Question | null> {
  if (!isAYearOrMore(range) || (await forTenant(tenant, (db) => findOpenReport(db, tenant.orgId, range)))) return null;
  await requireRoom(tenant, BIG_REPORT_CALLS);
  // Not how many are left: that changes with every call, and would undo the user's yes.
  return {
    summary: `The report for ${range.from} to ${range.to} counts as ${BIG_REPORT_CALLS} of the ${count(PLANS[tenant.plan].callsPerMonth)} calls your company has for ${monthOf()} (UTC). An ordinary question counts as 1. Build it?`,
    type: "build",
  };
}

/** Records a report and starts its run, or returns the unfinished one for the same dates. */
async function openReport(tenant: TenantContext, range: DateRange, tool: string): Promise<{ reportId: string; alreadyStarted: boolean }> {
  const reportId = crypto.randomUUID();
  const record = () => forTenant(tenant, (db) => recordReport(db, tenant.orgId, { reportId, userId: tenant.userId, plan: tenant.plan, ...range }), { write: true });
  let open = await record();
  // A report whose run died would block its dates forever: end it, then try once more.
  if (open && open !== "try again" && open.age > STUCK_AFTER_SECONDS && (await runIsDead(open.reportId))) {
    const dead = open.reportId;
    await forTenant(tenant, (db) => endReport(db, tenant.orgId, dead, "failed", DEAD_RUN), { write: true });
    open = await record();
  }
  if (open === "try again") throw new ToolInputError(`Another report for these dates finished at this very moment, so nothing was started. Call ${tool} again if you want a new one.`);
  if (open) return { reportId: open.reportId, alreadyStarted: true };

  // Only a report that is really started is paid for, and only once for two calls at the same moment.
  let giveBack = async () => {};
  if (isAYearOrMore(range)) {
    try {
      giveBack = await spend(tenant, BIG_REPORT_CALLS - 1);
    } catch (error) {
      const reason = error instanceof PlanLimitError ? "The company had too few calls left this month, so the report was not built." : "The report could not be started.";
      await forTenant(tenant, (db) => endReport(db, tenant.orgId, reportId, "failed", reason), { write: true });
      throw error;
    }
  }
  // Recorded first, so the run always finds its report.
  try {
    await startRun(tenant, reportId);
  } catch (error) {
    await giveBack();
    await forTenant(tenant, (db) => endReport(db, tenant.orgId, reportId, "failed", "The report could not be started."), { write: true });
    console.error(JSON.stringify({ event: "report_not_started", org: tenant.orgId, requestId: tenant.requestId, reportId, error: (error as Error).name }));
    throw new ToolInputError("The report couldn't be started just now. Please try again in a moment.");
  }
  return { reportId, alreadyStarted: false };
}

function checkYear(year: number): void {
  const thisYear = new Date().getUTCFullYear();
  if (year > thisYear) throw new ToolInputError(`${year} is in the future. Choose ${thisYear} or an earlier year.`);
}

export async function startReportQuestion(tenant: TenantContext, { year }: z.infer<typeof startReportInput>): Promise<Question | null> {
  checkYear(year);
  return costQuestion(tenant, calendarYear(year));
}

export async function startSalesReport(tenant: TenantContext, { year }: z.infer<typeof startReportInput>): Promise<StartReportOutput> {
  checkYear(year);
  const { reportId, alreadyStarted } = await openReport(tenant, calendarYear(year), "start_sales_report");
  return { runId: reportId, year, alreadyStarted };
}

function checkRange({ from, to }: z.infer<typeof generateReportInput>): DateRange {
  const range = { from, to };
  // A day ahead is allowed: the user's own day may have started before UTC's.
  const latest = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  if (range.from > range.to) throw new ToolInputError("from must not be after to.");
  if (range.to > latest) throw new ToolInputError(`${range.to} is in the future. Choose today or an earlier day.`);
  if (range.from < "1990-01-01") throw new ToolInputError("from must be 1990-01-01 or later.");
  if (isLongerThan(range, MAX_YEARS)) throw new ToolInputError(`A report covers at most ${MAX_YEARS} years.`);
  return range;
}

export async function generateReportQuestion(tenant: TenantContext, input: z.infer<typeof generateReportInput>): Promise<Question | null> {
  return costQuestion(tenant, checkRange(input));
}

export async function generateSalesReport(tenant: TenantContext, input: z.infer<typeof generateReportInput>): Promise<ReportRow> {
  const { reportId } = await openReport(tenant, checkRange(input), "generate_sales_report");
  return readReport(tenant, reportId);
}

/** Another company's report looks exactly like one that doesn't exist. */
export async function readReport(tenant: TenantContext, id?: string): Promise<ReportRow> {
  const report = await forTenant(tenant, (db) => findReport(db, tenant.orgId, id));
  if (!report) throw new ToolInputError(id ? "Your company has no report with that run ID. Leave the ID out to see the newest one." : "Your company has no reports yet. generate_sales_report starts one.");
  // The table is the record, but a run that died couldn't write to it.
  if (isOpen(report) && report.age > STUCK_AFTER_SECONDS && (await runIsDead(report.reportId))) return { ...report, status: "failed", reason: DEAD_RUN };
  return report;
}

const isOpen = ({ status }: ReportRow) => status === "building" || status === "confirming" || status === "waiting";

/** What the person is asked before a report of more than a year is built. */
export const sizeQuestion = (report: ReportRow): string =>
  `This report covers more than a year: ${report.orders ?? 0} orders from ${report.from} to ${report.to}. Build it?`;

export function reportStatus(report: ReportRow): ReportStatusOutput {
  const state = report.status === "waiting" ? "waiting_for_approval" : report.status === "confirming" ? "waiting_for_confirmation" : report.status;
  return {
    runId: report.reportId,
    from: report.from,
    to: report.to,
    startedAt: report.startedAt,
    state,
    finished: !isOpen(report),
    currentStep: report.currentStep,
    question: report.status === "confirming" ? sizeQuestion(report) : null,
    error: report.reason,
    report: report.summary,
  };
}

export async function getReportStatus(tenant: TenantContext, input: z.infer<typeof reportStatusInput>): Promise<ReportStatusOutput> {
  return reportStatus(await readReport(tenant, input.runId));
}

/** Hands the starter's answer to the run, which checks again that they are still a member. */
export async function answerSizeQuestion(tenant: TenantContext, report: ReportRow, goAhead: boolean): Promise<void> {
  if (report.createdBy !== tenant.userId) throw new ToolInputError("Only the person who started this report can answer its question.");
  try {
    await sendAnswer(tenant, report.reportId, goAhead);
  } catch (error) {
    console.error(JSON.stringify({ event: "answer_not_sent", org: tenant.orgId, requestId: tenant.requestId, reportId: report.reportId, error: (error as Error).name }));
    throw new ToolInputError("The answer couldn't be delivered just now, so the report is still waiting. Please try again in a moment.");
  }
}

function requireMayCancel(tenant: TenantContext, report: ReportRow): void {
  if (report.createdBy !== tenant.userId && tenant.role !== "admin") throw new ToolInputError("Only the person who started this report, or an admin, can cancel it.");
}

/** Ends a report that has no figures yet, and its run. One that has them is left as it is. */
export async function cancelReport(tenant: TenantContext, report: ReportRow): Promise<void> {
  requireMayCancel(tenant, report);
  // The table first: from here on, no step of the run can save or publish anything.
  const reason = report.createdBy === tenant.userId ? "The person who started this report cancelled it." : "An admin cancelled this report.";
  if (!(await forTenant(tenant, (db) => endReport(db, tenant.orgId, report.reportId, "cancelled", reason), { write: true }))) return;
  await stopRun(report.reportId).catch((error: unknown) => {
    console.error(JSON.stringify({ event: "run_not_stopped", org: tenant.orgId, requestId: tenant.requestId, reportId: report.reportId, error: (error as Error).name }));
  });
}

/** Only a cancel is final. Continuing is itself the answer to a question. */
export async function decideReportQuestion(tenant: TenantContext, { runId: id, decision }: z.infer<typeof decideReportInput>): Promise<Question | null> {
  if (decision !== "cancel") return null;
  const report = await readReport(tenant, id);
  if (!isOpen(report)) throw new ToolInputError(`This report is already ${report.status}, so there is nothing to decide.`);
  requireMayCancel(tenant, report);
  return { summary: `Cancel the sales report for ${report.from} to ${report.to}. It can't be resumed, only started again.`, type: "cancel" };
}

export async function decideReport(tenant: TenantContext, { runId: id, decision }: z.infer<typeof decideReportInput>): Promise<DecideReportOutput> {
  const report = await readReport(tenant, id);
  if (!isOpen(report)) throw new ToolInputError(`This report is already ${report.status}, so there is nothing to decide.`);
  if (decision === "cancel") await cancelReport(tenant, report);
  else if (report.status !== "confirming") throw new ToolInputError("This report isn't waiting for an answer about its size. Call get_report_status to see where it is.");
  else await answerSizeQuestion(tenant, report, true);
  return { runId: id, decision };
}

/** The figures are in the question, so what is approved is what was seen. */
export async function approveReportQuestion(tenant: TenantContext, { runId: id }: z.infer<typeof approveReportInput>): Promise<Question> {
  const { from, to, summary } = await readApprovable(tenant, id);
  const figures = summary ? `${summary.orders} orders, revenue ${summary.revenue.toFixed(2)}` : "no figures";
  return { summary: `Publish the sales report for ${from} to ${to} (${figures}) to your company. It can't be taken back.`, type: "publish" };
}

export async function approveReport(tenant: TenantContext, input: z.infer<typeof approveReportInput>): Promise<ApproveReportOutput> {
  const { reportId, from, to } = await readApprovable(tenant, input.runId);
  try {
    await sendApproval(tenant, reportId);
  } catch (error) {
    console.error(JSON.stringify({ event: "approval_not_sent", org: tenant.orgId, requestId: tenant.requestId, reportId, error: (error as Error).name }));
    throw new ToolInputError("The approval couldn't be delivered just now, so nothing was published. Check get_report_status, then try again.");
  }
  return { runId: reportId, from, to, approvalSent: true };
}

/** A report that waits for an admin, or an error that says why it can't be approved. */
async function readApprovable(tenant: TenantContext, id: string): Promise<ReportRow> {
  requireAdmin(tenant, "approve_report");
  const report = await readReport(tenant, id);
  const { status, reason } = report;
  if (status === "building" || status === "confirming") throw new ToolInputError("This report is still being built. Wait until get_report_status says waiting_for_approval, and show it to the user first.");
  if (status === "published") throw new ToolInputError("This report is already published. There is nothing left to approve.");
  if (status !== "waiting") throw new ToolInputError(`This report can't be approved any more: it is ${status}. ${reason ?? ""} Start a new one.`);
  return report;
}

export function startReportText({ runId, year, alreadyStarted }: StartReportOutput): string {
  return alreadyStarted
    ? `A report for ${year} is already in progress, so nothing new was started. Its run ID is ${runId}: call get_report_status to see where it is.`
    : `The ${year} report has started. Its run ID is ${runId}. It is built in the background: call get_report_status with this ID in a few seconds.`;
}

export function reportStatusText(s: ReportStatusOutput): string {
  const head = `Report for ${s.from} to ${s.to} (run ${s.runId}): ${s.state.replaceAll("_", " ")}.`;
  const next = {
    building: ` Current step: ${s.currentStep}. Check again with get_report_status in a few seconds.`,
    waiting_for_confirmation: ` ${s.question} Ask the user who started it, then call continue_or_cancel_report with their answer.`,
    waiting_for_approval: " The draft is ready but NOT published. An admin of the company can publish it with approve_report.",
    published: "",
    refused: ` ${s.error}`,
    expired: ` ${s.error}`,
    failed: ` ${s.error}`,
    cancelled: ` ${s.error}`,
  }[s.state];
  if (!s.report) return head + next;
  const { orders, units, revenue, topProducts, topCustomers } = s.report;
  const list = (lines: { label: string; revenue: number }[]) => lines.map((l) => `${quoted(l.label)} ${l.revenue.toFixed(2)}`).join("; ") || "none";
  return `${head}${next}\n${orders} orders, ${units} units, revenue ${revenue.toFixed(2)}.\nTop products: ${list(topProducts)}.\nTop customers: ${list(topCustomers)}.${DATA_NOTICE}`;
}

export function decideReportText({ runId, decision }: DecideReportOutput): string {
  return decision === "cancel" ? `Report ${runId} was cancelled. Nothing was published.` : `The answer was sent. The report is built now: call get_report_status with ${runId} in a few seconds.`;
}

export function approveReportText({ runId, from, to }: ApproveReportOutput): string {
  return `The approval of the report for ${from} to ${to} was sent. It is published once the server has checked your role again: call get_report_status with ${runId} to confirm before you tell the user it is published.`;
}
