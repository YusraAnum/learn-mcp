// The screen that stands between what the AI heard and what is saved (NOTES.md,
// decision 24). It shows the server's own question, and only the button here
// can answer it: the token that saves is given to this screen, not to the model.
import { useState } from "react";
import { Confirm } from "../library/Form.tsx";
import { Message, Screen } from "../library/Screen.tsx";
import { type Ask, ConfirmationNeeded, ToolRefused, useToolApp } from "../library/use-tool-app.ts";

type Step = "asking" | "saving" | "saved" | "declined";

/** The button says what it does. Anything that isn't listed is "Save". */
function label({ tool, args }: Ask): string {
  const reject = args.decision === "reject";
  if (tool === "approve_purchase_order") return reject ? "Reject order" : "Approve order";
  if (tool === "decide_stock_request") return reject ? "Reject request" : "Approve request";
  if (tool === "cancel_order_remainder") return "Cancel the rest";
  if (tool === "remove_member") return "Remove";
  if (tool === "invite_member") return "Invite";
  if (tool === "create_purchase_order") return "Order anyway";
  return "Save";
}

export function ConfirmCard() {
  const { ask, data, error, canCallTools, callTool, tellModel } = useToolApp<Record<string, unknown>>("stockroom-confirm-card");
  const [step, setStep] = useState<Step>("asking");
  const [problem, setProblem] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Loading…</Message>;
  // The tool had nothing to ask, or the chat app asked with a form of its own.
  if (!ask) return <Message>Saved.</Message>;
  const { tool, args, question, token } = ask;

  async function save() {
    setStep("saving");
    setProblem(null);
    try {
      const saved = await callTool<{ acceptAt?: string }>(tool, { ...args, confirmationToken: token });
      setLink(saved.acceptAt ?? null);
      setStep("saved");
      await tellModel(`The user tapped "${label({ tool, args, question, token })}" on the card, and it is saved:\n${question}`);
    } catch (reason) {
      setStep("asking");
      if (reason instanceof ConfirmationNeeded || (reason instanceof ToolRefused && reason.message.startsWith("This confirmation"))) {
        setProblem("This card can't save any more: it was already used, is older than 5 minutes, or the stock has changed since. Ask again in the chat if you still want it.");
      } else {
        setProblem(reason instanceof ToolRefused ? reason.message : "No answer came, so this may or may not be saved. Look at the record before you try again.");
      }
    }
  }
  async function decline() {
    setStep("declined");
    await tellModel(`The user tapped "Don't save" on the card. Nothing was saved:\n${question}`);
  }

  if (step === "saved") {
    return (
      <Screen title="Saved">
        <p className="question" role="status">{question}</p>
        {link && <p>The app sends no email. Tell them to sign in at {link} with that address and accept.</p>}
        {tool === "approve_purchase_order" && args.decision !== "reject" && <p>Now phone the supplier: the app doesn't contact them.</p>}
      </Screen>
    );
  }
  if (step === "declined") return <Screen title="Not saved"><p role="status">Nothing was changed.</p></Screen>;
  return (
    <Screen title="Check before you save">
      {!canCallTools || problem || step === "saving"
        ? <p className="question">{question}</p>
        : <Confirm title="Check before you save" question={question} yes={label(ask)} no="Don't save" onYes={save} onBack={decline} />}
      {step === "saving" && <p className="muted" role="status">Saving…</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
      {!canCallTools && <p className="error" role="alert">This chat app can't save from a screen, so nothing was saved. Open the app in Claude or ChatGPT on the web.</p>}
    </Screen>
  );
}
