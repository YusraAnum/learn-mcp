// The screen for get_import_status: how many rows are saved, which failed and why.
// While the import runs it asks the server for news itself, so the model needn't.
import { useState } from "react";
import type { ImportStatusOutput } from "../../src/tools/import-status-output.ts";
import { DataTable } from "../library/DataTable.tsx";
import { whole } from "../library/format.ts";
import { KpiCard, KpiRow } from "../library/KpiCard.tsx";
import { Progress, useChecks } from "../library/Report.tsx";
import { Message, Screen } from "../library/Screen.tsx";
import { ToolRefused, useToolApp } from "../library/use-tool-app.ts";

const HEADLINE: Record<ImportStatusOutput["state"], string> = {
  running: "Saving the rows…",
  finished: "Finished",
  refused: "Stopped",
  stalled: "Stuck: some rows have waited for more than an hour",
};

export function ImportStatus() {
  const { data, error, canCallTools, callTool, tellModel } = useToolApp<ImportStatusOutput>("stockroom-import-status");
  const [latest, setLatest] = useState<ImportStatusOutput | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const status = latest?.importId === data?.importId ? (latest ?? data) : data;
  const running = status?.state === "running";

  async function check() {
    try {
      const now = await callTool<ImportStatusOutput>("get_import_status", { importId: status!.importId });
      setLatest(now);
      setProblem(null);
      if (now.finished) await tellModel(`Import ${now.importId} has ended: ${now.rowsDone} rows saved, ${now.rowsFailed} failed. The user can see it on screen.`);
    } catch (reason) {
      setProblem(reason instanceof ToolRefused ? reason.message : "The server couldn't be reached. Trying again.");
    }
  }
  const { paused, again } = useChecks(running && canCallTools, 3_000, check);

  if (error) return <Message kind="error">{error}</Message>;
  if (!status) return <Message kind="loading">Looking up the import…</Message>;
  const { failures } = status;
  return (
    <Screen title="Order import" note={`Started ${status.startedAt.slice(0, 16).replace("T", " ")} UTC`}>
      <p role="status"><strong>{HEADLINE[status.state]}</strong></p>
      <Progress title="Rows handled" done={status.rowsDone + status.rowsFailed} of={status.totalRows} />
      <KpiRow>
        <KpiCard title="Saved as orders" value={whole(status.rowsDone)} note={`of ${whole(status.totalRows)} rows`} />
        <KpiCard title="Failed" value={whole(status.rowsFailed)} />
        {status.rowsWaiting > 0 && <KpiCard title="Waiting" value={whole(status.rowsWaiting)} />}
        {status.rowsNotImported > 0 && <KpiCard title="Not imported" value={whole(status.rowsNotImported)} />}
      </KpiRow>
      {status.refusedReason && <p className="error">{status.refusedReason}</p>}
      {failures.length > 0 && (
        <DataTable
          title="What went wrong"
          columns={[
            { title: "Reason", cell: (failure) => failure.reason },
            { title: "Rows in the file", cell: (failure) => `${failure.rows.join(", ")}${failure.count > failure.rows.length ? ` and ${failure.count - failure.rows.length} more` : ""}` },
          ]}
          rows={failures}
          rowKey={(failure) => failure.reason}
        />
      )}
      {status.otherReasons > 0 && <p className="muted">And {status.otherReasons} more reasons.</p>}
      {running && !canCallTools && <p className="muted">Ask in the chat how the import is going.</p>}
      {running && paused && <button type="button" onClick={again}>Check again</button>}
      {problem && <p className="error" role="alert">{problem}</p>}
    </Screen>
  );
}
