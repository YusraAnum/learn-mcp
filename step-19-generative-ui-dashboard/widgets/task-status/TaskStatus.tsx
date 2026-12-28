// The screen for generate_sales_report: where the report is, then the report.
//
// A host that follows the task itself (MCP Tasks) sends the result only when the
// task has ended, so until then the screen says the report is being built. Any
// other host sends the first status at once, and the screen asks the server for
// news itself, with the user's own sign-in.
import { useRef, useState } from "react";
import type { ReportStatusOutput } from "../../src/tools/reports-output.ts";
import { Chart } from "../library/Chart.tsx";
import { DataTable } from "../library/DataTable.tsx";
import { Confirm } from "../library/Form.tsx";
import { money, whole } from "../library/format.ts";
import { KpiCard, KpiRow } from "../library/KpiCard.tsx";
import { Steps, useChecks } from "../library/Report.tsx";
import { Message, Screen } from "../library/Screen.tsx";
import { ConfirmationNeeded, ToolRefused, useToolApp } from "../library/use-tool-app.ts";

const EVERY_MS = 3_000;
const EVERY_MS_WHILE_ASKING = 10_000;

const STEPS = ["Count the orders", "Read the orders", "Draft report", "Published"];
/** How many steps are done. Null when the report ended early. */
function stepsDone({ state, currentStep }: ReportStatusOutput): number | null {
  if (state === "published") return 4;
  if (state === "waiting_for_approval") return 3;
  if (state === "waiting_for_confirmation") return 1;
  if (state === "building") return currentStep === "Starting" ? 0 : 1;
  return null;
}

const HEADLINE: Record<ReportStatusOutput["state"], string> = {
  building: "Building the report…",
  waiting_for_confirmation: "Waiting for your answer",
  waiting_for_approval: "Draft ready, not published yet",
  published: "Published",
  refused: "Stopped",
  expired: "Expired",
  failed: "Failed",
  cancelled: "Cancelled",
};

type Line = NonNullable<ReportStatusOutput["report"]>["topProducts"][number];
function Lines({ title, lines }: { title: string; lines: Line[] }) {
  return (
    <DataTable
      title={title}
      columns={[
        { title: "Name", cell: (line) => line.label },
        { title: "Orders", cell: (line) => whole(line.orders), number: true },
        { title: "Revenue", cell: (line) => money(line.revenue), number: true },
      ]}
      rows={lines}
      rowKey={(line, index) => `${index} ${line.label}`}
    />
  );
}

export function TaskStatus() {
  const { input, data, error, canCallTools, callTool, tellModel } = useToolApp<ReportStatusOutput>("stockroom-task-status");
  const [latest, setLatest] = useState<ReportStatusOutput | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [asked, setAsked] = useState<ConfirmationNeeded | null>(null);
  const told = useRef(false);

  const report = latest?.runId === data?.runId ? (latest ?? data) : data;
  const settled = !report || report.finished || report.state === "waiting_for_approval";

  async function check(runId: string) {
    try {
      const now = await callTool<ReportStatusOutput>("get_report_status", { runId });
      setLatest(now);
      setProblem(null);
      if (now.report && !told.current) {
        told.current = true;
        await tellModel(`The sales report for ${now.from} to ${now.to} is ready. Read it with get_report_status, run ID ${runId}.`);
      }
    } catch (reason) {
      setProblem(reason instanceof ToolRefused ? reason.message : "The server couldn't be reached. Trying again.");
    }
  }

  const { paused, again } = useChecks(!settled && canCallTools, report?.state === "waiting_for_confirmation" ? EVERY_MS_WHILE_ASKING : EVERY_MS, () => check(report!.runId));

  async function decide(runId: string, decision: "continue" | "cancel", confirmationToken?: string) {
    setSending(true);
    setAsked(null);
    try {
      await callTool("continue_or_cancel_report", { runId, decision, ...(confirmationToken && { confirmationToken }) });
      await tellModel(decision === "cancel" ? `The user cancelled report ${runId} on screen.` : `The user confirmed on screen that report ${runId} may be built.`);
      await check(runId);
    } catch (reason) {
      if (reason instanceof ConfirmationNeeded) return setAsked(reason);
      setProblem(reason instanceof ToolRefused ? reason.message : "The answer couldn't be sent. Please try again.");
    } finally {
      setSending(false);
    }
  }

  if (error) return <Message kind="error">{error}</Message>;
  if (!report) {
    const dates = typeof input.from === "string" && typeof input.to === "string" ? ` for ${input.from} to ${input.to}` : "";
    return <Message kind="loading">Building the report{dates}…</Message>;
  }

  const done = stepsDone(report);
  const figures = report.report;
  return (
    <Screen title={`Sales report, ${report.from} to ${report.to}`}>
      <p role="status">
        <strong>{HEADLINE[report.state]}</strong>
        {report.state === "building" && <span className="muted"> · {report.currentStep}</span>}
      </p>
      {done !== null && <Steps steps={STEPS} done={done} />}
      {report.question && <p>{report.question}</p>}
      {report.error && <p className="error">{report.error}</p>}
      {problem && <p className="error" role="alert">{problem}</p>}

      {figures && (
        <>
          <KpiRow>
            <KpiCard title="Revenue" value={money(figures.revenue)} />
            <KpiCard title="Orders" value={whole(figures.orders)} />
            <KpiCard title="Units" value={whole(figures.units)} />
          </KpiRow>
          {figures.orders > 0 && (
            <>
              <Chart kind={figures.byMonth.length <= 36 ? "trend" : "ranking"} title="By month" of="month" bars={figures.byMonth} />
              <Lines title="Top products" lines={figures.topProducts} />
              <Lines title="Top customers" lines={figures.topCustomers} />
            </>
          )}
        </>
      )}

      {!settled && asked && (
        <Confirm title="Confirm" question={asked.question} yes="Yes, cancel it" onYes={() => void decide(report.runId, "cancel", asked.token)} onBack={() => setAsked(null)} />
      )}
      {!settled && !asked && (
        <div className="footer">
          <div className="buttons">
            {canCallTools && report.question && <button className="primary" disabled={sending} onClick={() => void decide(report.runId, "continue")}>Build it</button>}
            {canCallTools && <button disabled={sending} onClick={() => void decide(report.runId, "cancel")}>Cancel report</button>}
            {canCallTools && paused && <button onClick={again}>Check again</button>}
          </div>
          {!canCallTools && <span className="muted">Ask in the chat how the report is going.</span>}
        </div>
      )}
    </Screen>
  );
}
