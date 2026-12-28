// The screen for open_order_form: one new order, saved with create_order.
//
// "Save order" asks the host (Claude, ChatGPT) to call create_order. The host
// sends the call with the user's own sign-in, so the server checks the user, the
// company, every name and every quantity again. The lists and prices shown here
// are only a help: the price that counts is the one the server reads.
import { useRef, useState } from "react";
import type { CreateOrderOutput } from "../../src/tools/create-order-output.ts";
import type { OrderFormOutput } from "../../src/tools/order-form-output.ts";
import { DataTable } from "../library/DataTable.tsx";
import { Confirm, Field, Footer } from "../library/Form.tsx";
import { money } from "../library/format.ts";
import { Message, Screen } from "../library/Screen.tsx";
import { ConfirmationNeeded, ToolRefused, useToolApp, type ToolApp } from "../library/use-tool-app.ts";

const today = () => new Date().toISOString().slice(0, 10); // UTC, as the server counts days

export function OrderForm() {
  const app = useToolApp<OrderFormOutput>("stockroom-order-form");
  const { data, error } = app;
  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Loading the form…</Message>;
  if (data.totalCustomers === 0 || data.totalProducts === 0) {
    return <Message>Your company has no customers or no products yet, so there is nothing to order.</Message>;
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
      <Screen title={`Order ${saved.orderNumber} is saved`} note={`${saved.customer} · ${saved.orderDate}`}>
        <DataTable
          columns={[
            { title: "Product", cell: (line) => line.product },
            { title: "Quantity", cell: (line) => line.quantity, number: true },
            { title: "Price", cell: (line) => money(line.unitPrice), number: true, optional: true },
            { title: "Amount", cell: (line) => money(line.amount), number: true },
          ]}
          rows={saved.lines}
          rowKey={(line) => line.product}
        />
        <Footer note={<strong>Total {money(saved.total)}</strong>}>
          <button type="button" onClick={startAgain}>New order</button>
        </Footer>
      </Screen>
    );
  }

  return (
    <Screen title="New order">
      <form ref={form} onSubmit={(event) => event.preventDefault()}>
        {/* Locked while the user decides, so the yes is about what is on screen. */}
        <fieldset disabled={asked !== null || saving} className="plain">
        <Field title="Customer email" type="email" list="customers" required maxLength={254} autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        <datalist id="customers">
          {choices.customers.map((customer) => <option key={customer.email} value={customer.email}>{customer.name}</option>)}
        </datalist>
        <Field title="Order date" type="date" required max={today()} value={date} onChange={(e) => setDate(e.target.value)} />

        {lines.map((line, index) => (
          <div key={line.id} className="line">
            <Field title="Product" list="products" required maxLength={100} autoComplete="off" value={line.product} onChange={(e) => change(line.id, { product: e.target.value })} />
            <Field title="Quantity" type="number" required min={1} max={1000} step={1} value={line.quantity} onChange={(e) => change(line.id, { quantity: e.target.value })} />
            <button type="button" aria-label={`Remove line ${index + 1}`} disabled={lines.length === 1} onClick={() => setLines(lines.filter((other) => other.id !== line.id))}>✕</button>
          </div>
        ))}
        <datalist id="products">
          {choices.products.map((product) => <option key={product.name} value={product.name}>{money(product.listPrice)}</option>)}
        </datalist>
        </fieldset>
      </form>

      <div className="footer">
        <button type="button" disabled={lines.length >= 20 || asked !== null} onClick={() => setLines([...lines, { id: nextId.current++, product: "", quantity: "1" }])}>Add product</button>
        <span className="muted">{estimate > 0 && `About ${money(estimate)}`}</span>
      </div>
      {asked ? (
        <Confirm title="Confirm this order" question={asked.question} yes="Yes, save it" onYes={() => save(asked.token)} onBack={() => setAsked(null)} />
      ) : app.canCallTools ? (
        <Footer note={saving && "Saving…"}>
          <button type="button" className="primary" onClick={() => save()} disabled={saving}>Save order</button>
        </Footer>
      ) : (
        <p className="muted">This chat doesn't let the form save. Give the order details in the chat instead.</p>
      )}
      {problem && <p className="error" role="alert">{problem}</p>}
    </Screen>
  );
}
