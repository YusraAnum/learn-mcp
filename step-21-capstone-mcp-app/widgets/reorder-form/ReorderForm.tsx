// The screen for open_reorder_form: one product, with a suggested quantity that
// the user can change (NOTES.md, decision 14). "Save order" calls
// create_purchase_order through the host. The order then waits for the manager,
// so saving here sends nothing to a supplier.
import { useState } from "react";
import type { PurchaseOrder, ReorderForm as FormData } from "../../src/tools/purchase-orders-output.ts";
import { Field } from "../library/Form.tsx";
import { quantity } from "../library/format.ts";
import { Message, Screen } from "../library/Screen.tsx";
import { ToolRefused, useToolApp } from "../library/use-tool-app.ts";

export function ReorderForm() {
  const { data, error, canCallTools, callTool, tellModel } = useToolApp<FormData>("stockroom-reorder-form");
  // What the user typed. null: still what the server suggested.
  const [typed, setTyped] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<PurchaseOrder | null>(null);

  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Loading…</Message>;

  if (saved) {
    return (
      <Screen title={`Order ${saved.order} is saved`}>
        {saved.items.map((item) => <p key={item.product}><strong>{quantity(item.quantity)}</strong> {item.unit} of {item.product}</p>)}
        <p>Supplier: {saved.supplier}</p>
        <p className="muted" role="status">It waits for the manager's approval. Nothing was sent to the supplier.</p>
      </Screen>
    );
  }

  const text = typed ?? (data.suggested === null ? "" : String(data.suggested));
  const supplier = chosen ?? data.supplier ?? "";
  const amount = Number(text);

  async function save() {
    if (!(amount > 0)) return setProblem("Type how many to order.");
    if (!supplier) return setProblem("Choose a supplier.");
    setSaving(true);
    setProblem(null);
    try {
      const order = await callTool<PurchaseOrder>("create_purchase_order", { supplier, items: [{ product: data!.product, quantity: amount }] });
      setSaved(order);
      await tellModel(`The user saved purchase order ${order.order} on the reorder form. It waits for a manager's approval.`);
    } catch (reason) {
      // Without an answer nobody knows if it was saved, and a second try could order twice.
      setProblem(reason instanceof ToolRefused ? reason.message : "No answer came, so the order may or may not be saved. Ask for the waiting orders before you try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Screen title={`Order ${data.product}`}>
      <dl className="facts">
        <dt>Available</dt><dd>{quantity(data.stock)} {data.unit}</dd>
        <dt>Reorder level</dt><dd>{quantity(data.reorderLevel)} {data.unit}</dd>
        <dt>Daily sales</dt><dd>{data.dailySales === null ? "not known yet" : `${quantity(data.dailySales)} ${data.unit}`}</dd>
        <dt>Delivery takes</dt><dd>{data.deliveryDays === null ? "not set yet" : `${data.deliveryDays} ${data.deliveryDays === 1 ? "day" : "days"}`}</dd>
        {data.safetyStock !== null && <><dt>Safety stock</dt><dd>{quantity(data.safetyStock)} {data.unit}</dd></>}
        {data.onOrder > 0 && <><dt>Already ordered</dt><dd>{quantity(data.onOrder)} {data.unit}</dd></>}
      </dl>
      {data.warning && <p className="warning">{data.warning}</p>}
      <div className="amount">
        <Field title={`Quantity (${data.unit})`} type="number" inputMode="decimal" min="0" step="any" value={text} disabled={saving} onChange={(event) => setTyped(event.target.value)} />
      </div>
      <p className="why muted">{data.why}</p>
      <label className="field">
        <span className="muted">Supplier</span>
        <select value={supplier} disabled={saving} onChange={(event) => setChosen(event.target.value)}>
          {!data.supplier && <option value="">Choose a supplier</option>}
          {data.suppliers.map((name) => <option key={name}>{name}</option>)}
        </select>
      </label>
      {problem && <p className="error" role="alert">{problem}</p>}
      {canCallTools
        ? <button type="button" className="primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save order"}</button>
        : <p className="muted">This chat app can't save from a screen. Type the order in the chat instead.</p>}
      <p className="muted">The manager approves it before anything is ordered.</p>
    </Screen>
  );
}
