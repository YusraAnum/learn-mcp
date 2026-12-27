// The MCP Tasks extension: a sales report as a task. A client that declares the
// extension gets a task handle from generate_sales_report and follows it with
// tasks/get, tasks/update and tasks/cancel. The SDK has no server side for the
// extension, so the three methods are registered here.
//
// The task ID is the report's ID, which is also its Workflow run's ID. Every
// method first looks it up in the caller's own company, under row-level
// security, so knowing an ID gives nobody a right to it.
//
// A task ends when its report has figures. An admin's approval, which can take
// days, is a decision about the finished report and not part of the task.
import {
  CLIENT_CAPABILITIES_META_KEY,
  MissingRequiredClientCapabilityError,
  ProtocolError,
  ProtocolErrorCode,
  type CallToolResult,
  type ClientCapabilities,
  type McpServer,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { isLongerThanAYear, type ReportRow } from "../reports/store";
import { requireWriteAllowance } from "../state";
import type { TenantContext } from "../tenant/context";
import { ToolInputError } from "../tools/errors";
import { answerSizeQuestion, cancelReport, readReport, reportStatus, reportStatusText, sizeQuestion } from "../tools/reports";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
/** The one question a task can ask. Used once per task, as the extension requires of a key. */
const SIZE_QUESTION = "confirm_size";

// Extensions are declared on every request, not once per connection.
function declared(ctx: ServerContext): ClientCapabilities {
  // The SDK checked these values; its type for them is empty.
  const envelope = ctx.mcpReq.envelope as { [CLIENT_CAPABILITIES_META_KEY]?: ClientCapabilities } | undefined;
  return envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? {};
}

/** Whether this caller can follow this report as a task, including any question it will ask. */
export function canFollowAsTask(ctx: ServerContext, report: ReportRow): boolean {
  const { extensions, elicitation } = declared(ctx);
  if (!extensions?.[TASKS_EXTENSION]) return false;
  // An empty elicitation capability means forms.
  const showsForms = elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined);
  return showsForms || !isLongerThanAYear(report);
}

const summaryOf = (report: ReportRow): CallToolResult => {
  const status = reportStatus(report);
  return { content: [{ type: "text", text: reportStatusText(status) }], structuredContent: status };
};

/** The report's state in the extension's words. "completed", "failed" and "cancelled" never change again. */
function detailsOf(report: ReportRow): Record<string, unknown> & { statusMessage: string } {
  if (report.summary) return { status: "completed", statusMessage: "The report is ready.", result: summaryOf(report) };
  if (report.status === "failed") return { status: "failed", statusMessage: report.reason ?? "The report failed.", error: { code: ProtocolErrorCode.InternalError, message: report.reason ?? "The report failed." } };
  if (report.status === "building") return { status: "working", statusMessage: report.currentStep, pollIntervalMs: 3_000 };
  if (report.status === "confirming") {
    return {
      status: "input_required",
      statusMessage: report.currentStep,
      pollIntervalMs: 10_000,
      inputRequests: {
        [SIZE_QUESTION]: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message: sizeQuestion(report),
            requestedSchema: { type: "object", properties: { confirm: { type: "boolean", title: "Build this report" } }, required: ["confirm"] },
          },
        },
      },
    };
  }
  return { status: "cancelled", statusMessage: report.reason ?? "The report was not built." };
}

/** ttlMs null: a report is kept, so its task never expires. */
function taskOf(report: ReportRow) {
  return { taskId: report.reportId, createdAt: report.startedAt, lastUpdatedAt: report.updatedAt, ttlMs: null, ...detailsOf(report) };
}

/** What generate_sales_report returns instead of a result. Its report is already saved, so tasks/get finds it. */
export function taskHandle(report: ReportRow): CallToolResult {
  const { result: _result, error: _error, inputRequests: _inputRequests, ...task } = taskOf(report) as ReturnType<typeof taskOf> & Record<string, unknown>;
  // The SDK's type for a tool's result has no word for a task; the wire does.
  return { resultType: "task", ...task } as unknown as CallToolResult;
}

const taskParams = z.object({ taskId: z.string().max(100) });
const formAnswer = z.union([
  z.object({ action: z.literal("accept"), content: z.object({ confirm: z.boolean() }) }),
  z.object({ action: z.enum(["decline", "cancel"]) }),
]);

export function registerTasks(server: McpServer, tenant: TenantContext, logError: (error: unknown) => void): void {
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });

  /** The same checks for all three methods, and errors that say no more than a tool's would. */
  const method = (name: string, run: (report: ReportRow, ctx: ServerContext) => Promise<Record<string, unknown>>) =>
    server.server.setRequestHandler(name, { params: taskParams }, async (input, ctx) => {
      if (!declared(ctx).extensions?.[TASKS_EXTENSION]) throw new MissingRequiredClientCapabilityError({ requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } });
      try {
        if (name !== "tasks/get") await requireWriteAllowance(tenant);
        // Not the shape of an ID: not looked up, but answered the same way.
        const report = z.uuid().safeParse(input.taskId).success ? await readReport(tenant, input.taskId).catch(notFound) : null;
        if (!report) throw new ToolInputError("Task not found.");
        return await run(report, ctx);
      } catch (error) {
        if (error instanceof ToolInputError) throw new ProtocolError(ProtocolErrorCode.InvalidParams, error.message);
        logError(error);
        throw new ProtocolError(ProtocolErrorCode.InternalError, "Stockroom's data couldn't be reached just now. Please try again in a moment.");
      }
    });

  method("tasks/get", async (report) => taskOf(report));

  method("tasks/update", async (report, ctx) => {
    // The SDK moves inputResponses out of a request's params, to here.
    const answers = ctx.mcpReq.inputResponses ?? {};
    // Nothing is asked any more, or the answer is to something we never asked.
    if (report.status !== "confirming" || !Object.hasOwn(answers, SIZE_QUESTION)) return {};
    const answer = formAnswer.safeParse(answers[SIZE_QUESTION]);
    if (!answer.success) throw new ToolInputError(`The answer to ${SIZE_QUESTION} needs an action, and confirm (true or false) when it is accepted.`);
    // Declining or closing the form is a no: we don't build what nobody agreed to.
    await answerSizeQuestion(tenant, report, answer.data.action === "accept" && answer.data.content.confirm);
    return {};
  });

  // A task that has ended stays as it is, and the client is still told "received".
  method("tasks/cancel", async (report) => {
    if (!report.summary) await cancelReport(tenant, report);
    return {};
  });
}

/** Only "no such report" becomes null. A database that is down must not look like a missing task. */
function notFound(error: unknown): null {
  if (error instanceof ToolInputError) return null;
  throw error;
}
