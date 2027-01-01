// The screen for get_purchase_order: everything a manager needs to decide on
// one order (NOTES.md, decision 16). "Approve" only asks. The server answers
// with its own question and a token that works once, and nothing is saved until
// "Confirm approval" sends that token back.
import { useState } from "react";
import type { OrderCard as Order, PurchaseOrder } from "../../src/tools/purchase-orders-output.ts";
import { Confirm } from "../library/Form.tsx";
import { dayName, quantity } from "../library/format.ts";
import { Message, Screen } from "../library/Screen.tsx";
import { ConfirmationNeeded, ToolRefused, useToolApp } from "../library/use-tool-app.ts";

type Decision = "approve" | "reject";
interface Asked { decision: Decision; args: Record<string, unknown>; question: string; token: string }

const STATUS: Record<Order["status"], string> = {
  waiting: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
  partially_received: "Partly received",
  received: "Received",
  closed: "Closed, the rest was cancelled",
};
const EVENT: Record<Order["history"][number]["event"], string> = { written: "Written", approved: "Approved", rejected: "Rejected", received: "Goods came", closed: "The rest was cancelled" };

/** "2027-01-01 14:05" as "1 Jan 2027, 14:05". */
const moment = (at: string) => [dayName(at), at.slice(11)].filter(Boolean).join(", ");

export function OrderCard() {
  const { data, error, canCallTools, callTool, tellModel } = useToolApp<Order>("stockroom-order-card");
  const [newer, setNewer] = useState<Order | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Loading…</Message>;
  const order = newer ?? data;

  async function reload() {
    // If this fails, the old card stays. A second decision is refused by the server anyway.
    await callTool<Order>("get_purchase_order", { order: order.order }).then(setNewer, () => {});
  }

  /** Without a token the server only asks. With one it saves. */
  async function send(decision: Decision, args: Record<string, unknown>, token?: string) {
    setBusy(true);
    setProblem(null);
    try {
      const saved = await callTool<PurchaseOrder>("approve_purchase_order", token ? { ...args, confirmationToken: token } : args);
      setNewer({ ...order, ...saved, items: order.items, canDecide: false, likelyOn: null });
      setAsked(null);
      await tellModel(`The user ${saved.status} purchase order ${saved.order} on the order card.${saved.status === "approved" ? " Nobody told the supplier: the user must phone." : ""}`);
      await reload();
    } catch (reason) {
      if (reason instanceof ConfirmationNeeded) return setAsked({ decision, args, question: reason.question, token: reason.token });
      setAsked(null);
      setProblem(reason instanceof ToolRefused ? reason.message : !token ? "No answer came. Nothing was saved, so you can try again." : "No answer came, so the decision may or may not be saved. Open the order again to see its status.");
      // A colleague may have decided first: show what is true now.
      if (reason instanceof ToolRefused) await reload();
    } finally {
      setBusy(false);
    }
  }
  const ask = (decision: Decision) => send(decision, { order: order.order, decision, ...(decision === "approve" && order.likelyOn ? { expectedOn: order.likelyOn } : {}) });

  if (asked) {
    const approve = asked.decision === "approve";
    return (
      <Screen title={approve ? "Check before you approve" : "Check before you reject"}>
        {busy
          ? <p className="muted" role="status">Saving…</p>
          : <Confirm title="Confirm" question={asked.question} yes={approve ? "Confirm approval" : "Confirm rejection"} onYes={() => send(asked.decision, asked.args, asked.token)} onBack={() => setAsked(null)} />}
      </Screen>
    );
  }

  const waiting = order.status === "waiting";
  return (
    <Screen title={`Purchase order ${order.order}`}>
      <span className={`badge ${order.status}`} role="status">{STATUS[order.status]}</span>
      {order.items.map((item) => (
        <section className="item" key={item.product}>
          <h2>{item.product}</h2>
          <p className="big">{quantity(item.quantity)} <small>{item.unit}</small></p>
          {waiting && <p className="muted">In the shop: {quantity(item.stock)} · Reorder at {quantity(item.reorderLevel)} · {item.dailySales === null ? "No sales recorded" : `Sells ${quantity(item.dailySales)} a day`}</p>}
          {item.received > 0 && <p className="muted">{quantity(item.received)} came{item.stillToCome > 0 && `, ${quantity(item.stillToCome)} still to come`}{item.cancelled > 0 && `, ${quantity(item.cancelled)} cancelled`}</p>}
        </section>
      ))}
      <dl className="facts">
        <dt>Supplier</dt><dd>{order.supplier}</dd>
        {order.phone && <><dt>Phone</dt><dd>{order.phone}</dd></>}
        <dt>Order date</dt><dd>{dayName(order.orderedOn)}</dd>
        {!order.receivedOn && order.status !== "rejected" && order.status !== "closed" && <><dt>Expected</dt><dd>{order.expectedOn ? dayName(order.expectedOn) : order.likelyOn ? `about ${dayName(order.likelyOn)}` : "not known"}</dd></>}
        <dt>Prepared by</dt><dd>{order.createdBy}</dd>
      </dl>
      <details>
        <summary>History ({order.history.length})</summary>
        <ul className="history">
          {order.history.map((e, i) => (
            <li key={i}>
              <strong>{EVENT[e.event]}</strong>{e.goods.length > 0 && `: ${e.goods.map((g) => `${quantity(g.quantity)} ${g.unit} of ${g.product}`).join(", ")}`}
              <div className="muted">{e.by}, {moment(e.at)}</div>
            </li>
          ))}
        </ul>
      </details>
      {problem && <p className="error" role="alert">{problem}</p>}
      {order.status === "approved" && <p>Now phone the supplier: the app doesn't contact them.</p>}
      {waiting && !order.canDecide && <p className="muted">Only the manager can approve or reject it.</p>}
      {order.canDecide && !canCallTools && <p className="muted">This chat app can't save from a screen. Say in the chat that you approve or reject order {order.order}.</p>}
      {order.canDecide && canCallTools && (
        <div className="decide">
          <button type="button" className="primary" disabled={busy} onClick={() => ask("approve")}>Approve order</button>
          <button type="button" className="reject" disabled={busy} onClick={() => ask("reject")}>Reject order</button>
        </div>
      )}
    </Screen>
  );
}
