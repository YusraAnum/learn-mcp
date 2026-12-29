// The screen for view_draft: the order as it stands, what it still needs, and
// buttons to save it or throw it away. Both buttons call the server through the
// host with the user's own sign-in, and the server asks for a yes first.
import { useState } from "react";
import type { DraftOutput, SubmitDraftOutput } from "../../src/tools/draft-order-output.ts";
import { DataTable } from "../library/DataTable.tsx";
import { Confirm, Footer } from "../library/Form.tsx";
import { dayName, money } from "../library/format.ts";
import { Message, Screen } from "../library/Screen.tsx";
import { ConfirmationNeeded, ToolRefused, useToolApp } from "../library/use-tool-app.ts";

type Action = "submit_draft" | "clear_draft";
const YES: Record<Action, string> = { submit_draft: "Yes, save the order", clear_draft: "Yes, throw it away" };

export function OrderDraft() {
  const { data, error, canCallTools, callTool, tellModel } = useToolApp<DraftOutput>("stockroom-order-draft");
  const [asked, setAsked] = useState<{ action: Action; question: ConfirmationNeeded } | null>(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [ended, setEnded] = useState<string | null>(null);

  async function send(action: Action, confirmationToken?: string) {
    if (sending) return;
    setSending(true);
    setAsked(null);
    setProblem(null);
    try {
      const result = await callTool<Partial<SubmitDraftOutput>>(action, confirmationToken ? { confirmationToken } : {});
      const saved = action === "submit_draft" ? `Order ${result.orderNumber} is saved for ${result.customer}, total ${money(result.total ?? 0)}.` : "The draft is cleared. No saved order was touched.";
      setEnded(saved);
      await tellModel(`On the draft screen, the user pressed ${action === "submit_draft" ? "Submit" : "Clear"}. ${saved} Don't do it again.`);
    } catch (reason) {
      if (reason instanceof ConfirmationNeeded) return setAsked({ action, question: reason });
      setProblem(
        reason instanceof ToolRefused ? reason.message.replace(/^\w+: /, "")
        : confirmationToken ? "No answer came back. Ask in the chat to see the draft and your latest orders before you try again."
        // Without a token the server only asks, so a lost answer changed nothing. Some apps don't pass its question on.
        : `This app couldn't show the question that comes first, so nothing was changed. Write in the chat instead: "${action === "submit_draft" ? "Submit" : "Clear"} my draft order."`,
      );
    } finally {
      setSending(false);
    }
  }

  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Loading your draft…</Message>;
  if (ended) return <Screen title={ended}>{null}</Screen>;
  if (data.empty) return <Message>You have no draft order. Say in the chat what you want to order to start one.</Message>;

  const who = data.customer ? `${data.customer.name ?? "Unknown customer"} (${data.customer.email})` : "No customer yet";
  return (
    <Screen title="Your draft order" note={`${who} · ${data.orderDate ? dayName(data.orderDate) : "dated the day you submit it"} · not saved as an order yet`}>
      {data.lines.length > 0 && (
        <DataTable
          columns={[
            { title: "Product", cell: (line) => line.product },
            { title: "Quantity", cell: (line) => line.quantity, number: true },
            { title: "Price", cell: (line) => (line.unitPrice === null ? "not in the catalog" : money(line.unitPrice)), number: true, optional: true },
            { title: "Amount", cell: (line) => (line.amount === null ? "" : money(line.amount)), number: true },
          ]}
          rows={data.lines}
          rowKey={(line) => line.product}
        />
      )}
      {data.missing.length > 0 && (
        <>
          <p>Still needed:</p>
          <ul>{data.missing.map((what) => <li key={what}>{what}</li>)}</ul>
        </>
      )}
      {asked ? (
        <Confirm title="Confirm" question={asked.question.question} yes={YES[asked.action]} onYes={() => void send(asked.action, asked.question.token)} onBack={() => setAsked(null)} />
      ) : (
        <Footer note={sending ? "Sending…" : <>Estimated total <strong>{money(data.estimatedTotal)}</strong> at today's prices</>}>
          {canCallTools && (
            <>
              <button type="button" disabled={sending} onClick={() => void send("clear_draft")}>Clear</button>
              <button type="button" className="primary" disabled={sending || data.missing.length > 0} onClick={() => void send("submit_draft")}>Submit</button>
            </>
          )}
        </Footer>
      )}
      {problem && <p className="error" role="alert">{problem}</p>}
    </Screen>
  );
}
