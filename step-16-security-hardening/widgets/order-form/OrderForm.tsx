// The screen for open_order_form: one new order, saved with create_order.
//
// "Save order" asks the host (Claude, ChatGPT) to call create_order. The host
// sends the call with the user's own sign-in, so the server checks the user, the
// company, every name and every quantity again. The lists and prices shown here
// are only a help: the price that counts is the one the server reads.
import { useRef, useState } from "react";
import type { CreateOrderOutput } from "../../src/tools/create-order-output.ts";
import type { OrderFormOutput } from "../../src/tools/order-form-output.ts";
import { ConfirmationNeeded, ToolRefused, useToolApp, type ToolApp } from "../shared/use-tool-app.ts";

const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today = () => new Date().toISOString().slice(0, 10); // UTC, as the server counts days

export function OrderForm() {
  const app = useToolApp<OrderFormOutput>("stockroom-order-form");
  const { data, error } = app;
  if (error) return <p className="widget error" role="alert">{error}</p>;
  if (!data) return <p className="widget muted" role="status">Loading the form…</p>;
  if (data.totalCustomers === 0 || data.totalProducts === 0) {
    return <p className="widget muted">Your company has no customers or no products yet, so there is nothing to order.</p>;
  }
  return <Form choices={data} app={app} />;
}

interface Line {
  id: number;
  product: string;
  quantity: string;
}

function Form({ choices, app }: { choices: OrderFormOutput; app: ToolApp<OrderFormOutput> }) {
  const { draft } = choices;
  const form = useRef<HTMLFormElement>(null);
  const nextId = useRef(draft.lines.length + 1);
  const [email, setEmail] = useState(draft.customerEmail ?? "");
  const [date, setDate] = useState(draft.orderDate ?? today());
  const [lines, setLines] = useState<Line[]>(
    draft.lines.length ? draft.lines.map((line, id) => ({ id, product: line.product, quantity: String(line.quantity) })) : [{ id: 0, product: "", quantity: "1" }],
  );
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The server's question, while the user decides.
  const [asked, setAsked] = useState<ConfirmationNeeded | null>(null);
  const [saved, setSaved] = useState<CreateOrderOutput | null>(null);

  const change = (id: number, part: Partial<Line>) => setLines(lines.map((line) => (line.id === id ? { ...line, ...part } : line)));
  const priceOf = (product: string) => choices.products.find((p) => p.name.toLowerCase() === product.trim().toLowerCase())?.listPrice;
  const amounts = lines.map((line) => (priceOf(line.product) ?? NaN) * Number(line.quantity));
  const estimate = amounts.reduce((sum, amount) => sum + amount, 0);

  async function save(confirmationToken?: string) {
    // A plain button, not a form submit: hosts may block submits in the frame.
    if (saving || !form.current?.reportValidity()) return;
    setSaving(true);
    setProblem(null);
    setAsked(null);
    try {
      const order = await app.callTool<CreateOrderOutput>("create_order", {
        customerEmail: email.trim(),
        orderDate: date,
        lines: lines.map((line) => ({ product: line.product.trim(), quantity: Number(line.quantity) })),
        ...(confirmationToken && { confirmationToken }),
      });
      setSaved(order);
      await app.tellModel(`The user saved order ${order.orderNumber} with the order form: customer ${order.customer}, date ${order.orderDate}, total ${order.total.toFixed(2)}. Don't create it again.`);
    } catch (reason) {
      if (reason instanceof ConfirmationNeeded) return setAsked(reason);
      // Without an answer we can't know if it was saved, and saving twice makes two orders.
      setProblem(
        reason instanceof ToolRefused
          ? reason.message.replace(/^create_order: /, "")
          : "No answer came back, so this order may or may not be saved. Check your latest orders before you press Save again.",
      );
    } finally {
      setSaving(false);
    }
  }

  function startAgain() {
    setSaved(null);
    setEmail("");
    setDate(today());
    setLines([{ id: nextId.current++, product: "", quantity: "1" }]);
  }

  if (saved) {
    return (
      <main className="widget">
        <h1 role="status">Order {saved.orderNumber} is saved</h1>
        <p className="readout muted">{saved.customer} · {saved.orderDate}</p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col" className="number">Quantity</th>
                <th scope="col" className="number optional">Price</th>
                <th scope="col" className="number">Amount</th>
              </tr>
            </thead>
            <tbody>
              {saved.lines.map((line) => (
                <tr key={line.product}>
                  <td>{line.product}</td>
                  <td className="number">{line.quantity}</td>
                  <td className="number optional">{money.format(line.unitPrice)}</td>
                  <td className="number">{money.format(line.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="footer">
          <strong>Total {money.format(saved.total)}</strong>
          <button type="button" onClick={startAgain}>New order</button>
        </div>
      </main>
    );
  }

  return (
    <main className="widget">
      <h1>New order</h1>
      <form ref={form} onSubmit={(event) => event.preventDefault()}>
        {/* Locked while the user decides, so the yes is about what is on screen. */}
        <fieldset disabled={asked !== null || saving} className="plain">
        <label className="field">
          <span className="muted">Customer email</span>
          <input type="email" list="customers" required maxLength={254} autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <datalist id="customers">
          {choices.customers.map((customer) => <option key={customer.email} value={customer.email}>{customer.name}</option>)}
        </datalist>
        <label className="field">
          <span className="muted">Order date</span>
          <input type="date" required max={today()} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>

        {lines.map((line, index) => (
          <div key={line.id} className="line">
            <label>
              <span className="muted">Product</span>
              <input list="products" required maxLength={100} autoComplete="off" value={line.product} onChange={(e) => change(line.id, { product: e.target.value })} />
            </label>
            <label>
              <span className="muted">Quantity</span>
              <input type="number" required min={1} max={1000} step={1} value={line.quantity} onChange={(e) => change(line.id, { quantity: e.target.value })} />
            </label>
            <button type="button" aria-label={`Remove line ${index + 1}`} disabled={lines.length === 1} onClick={() => setLines(lines.filter((other) => other.id !== line.id))}>✕</button>
          </div>
        ))}
        <datalist id="products">
          {choices.products.map((product) => <option key={product.name} value={product.name}>{money.format(product.listPrice)}</option>)}
        </datalist>
        </fieldset>
      </form>

      <div className="footer">
        <button type="button" disabled={lines.length >= 20 || asked !== null} onClick={() => setLines([...lines, { id: nextId.current++, product: "", quantity: "1" }])}>Add product</button>
        <span className="muted">{estimate > 0 && `About ${money.format(estimate)}`}</span>
      </div>
      {asked ? (
        <div role="alertdialog" aria-label="Confirm this order">
          <p className="question">{asked.question}</p>
          <div className="footer">
            <button type="button" onClick={() => setAsked(null)}>Go back</button>
            <button type="button" className="primary" onClick={() => save(asked.token)}>Yes, save it</button>
          </div>
        </div>
      ) : app.canCallTools ? (
        <div className="footer">
          <span className="muted" role="status">{saving && "Saving…"}</span>
          <button type="button" className="primary" onClick={() => save()} disabled={saving}>Save order</button>
        </div>
      ) : (
        <p className="muted">This chat doesn't let the form save. Give the order details in the chat instead.</p>
      )}
      {problem && <p className="error" role="alert">{problem}</p>}
    </main>
  );
}
