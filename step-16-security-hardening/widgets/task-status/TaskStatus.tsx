// The screen for generate_sales_report: where the report is, then the report.
//
// A host that follows the task itself (MCP Tasks) sends the result only when the
// task has ended, so until then the screen says the report is being built. Any
// other host sends the first status at once, and the screen asks the server for
// news itself, with the user's own sign-in.
import { useEffect, useRef, useState } from "react";
import type { ReportStatusOutput } from "../../src/tools/reports-output.ts";
import { ConfirmationNeeded, ToolRefused, useToolApp } from "../shared/use-tool-app.ts";

const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat("en-US");

const EVERY_MS = 3_000;
const EVERY_MS_WHILE_ASKING = 10_000;
/** Then it stops by itself: a chat left open must not call the server for days. */
const MAX_CHECKS = 200;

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

function Lines({ title, lines }: { title: string; lines: { label: string; orders: number; revenue: number }[] }) {
  return (
    <div className="scroll">
      <table>
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col" className="number">Orders</th>
            <th scope="col" className="number">Revenue</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) => (
            <tr key={`${index} ${line.label}`}>
              <td>{line.label}</td>
              <td className="number">{whole.format(line.orders)}</td>
              <td className="number">{money.format(line.revenue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TaskStatus() {
  const { input, data, error, canCallTools, callTool, tellModel } = useToolApp<ReportStatusOutput>("stockroom-task-status");
  const [latest, setLatest] = useState<ReportStatusOutput | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [checks, setChecks] = useState(0);
  const [sending, setSending] = useState(false);
  const [asked, setAsked] = useState<ConfirmationNeeded | null>(null);
  const told = useRef(false);

  const report = latest?.runId === data?.runId ? (latest ?? data) : data;
  const settled = !report || report.finished || report.state === "waiting_for_approval";
  const paused = checks >= MAX_CHECKS;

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

  // One check at a time: the next is planned only after the last one answered.
  useEffect(() => {
    if (!report || settled || paused || !canCallTools) return;
    const timer = setTimeout(() => void check(report.runId).finally(() => setChecks((n) => n + 1)), report.state === "waiting_for_confirmation" ? EVERY_MS_WHILE_ASKING : EVERY_MS);
    return () => clearTimeout(timer);
  }, [report?.runId, report?.state, settled, paused, canCallTools, checks]);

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
      setChecks((n) => n + 1);
    }
  }

  if (error) return <p className="widget error" role="alert">{error}</p>;
  if (!report) {
    const dates = typeof input.from === "string" && typeof input.to === "string" ? ` for ${input.from} to ${input.to}` : "";
    return <p className="widget muted" role="status">Building the report{dates}…</p>;
  }

  const done = stepsDone(report);
  const figures = report.report;
  return (
    <main className="widget">
      <h1>Sales report, {report.from} to {report.to}</h1>
      <p role="status">
        <strong>{HEADLINE[report.state]}</strong>
        {report.state === "building" && <span className="muted"> · {report.currentStep}</span>}
      </p>
      {done !== null && (
        <ol className="steps">
          {STEPS.map((step, index) => (
            <li key={step} className={index < done ? "done" : undefined} aria-current={index === done ? "step" : undefined}>
              <span aria-hidden="true">{index < done ? "✓" : index === done ? "●" : "○"}</span> {step}
              {index < done && <span className="hidden"> (done)</span>}
            </li>
          ))}
        </ol>
      )}
      {report.question && <p>{report.question}</p>}
      {report.error && <p className="error">{report.error}</p>}
      {problem && <p className="error" role="alert">{problem}</p>}

      {figures && (
        <>
          <p>
            Revenue <strong>{money.format(figures.revenue)}</strong> · {whole.format(figures.orders)} orders · {whole.format(figures.units)} units
          </p>
          {figures.orders > 0 && (
            <>
              <Lines title="Top products" lines={figures.topProducts} />
              <Lines title="Top customers" lines={figures.topCustomers} />
              <details>
                <summary>Show the months</summary>
                <Lines title="By month" lines={figures.byMonth} />
              </details>
            </>
          )}
        </>
      )}

      {!settled && asked && (
        <div role="alertdialog" aria-label="Confirm">
          <p className="question">{asked.question}</p>
          <div className="buttons">
            <button type="button" onClick={() => setAsked(null)}>Go back</button>
            <button type="button" className="primary" onClick={() => void decide(report.runId, "cancel", asked.token)}>Yes, cancel it</button>
          </div>
        </div>
      )}
      {!settled && !asked && (
        <div className="footer">
          <div className="buttons">
            {canCallTools && report.question && <button className="primary" disabled={sending} onClick={() => void decide(report.runId, "continue")}>Build it</button>}
            {canCallTools && <button disabled={sending} onClick={() => void decide(report.runId, "cancel")}>Cancel report</button>}
            {canCallTools && paused && <button onClick={() => { setChecks(0); void check(report.runId); }}>Check again</button>}
          </div>
          {!canCallTools && <span className="muted">Ask in the chat how the report is going.</span>}
        </div>
      )}
    </main>
  );
}
