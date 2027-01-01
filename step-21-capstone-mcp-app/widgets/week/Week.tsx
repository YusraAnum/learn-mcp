// The screen for show_week_dashboard: four parts, each for one decision
// (NOTES.md, decision 17). Closed, they fit on one phone screen and say what
// matters. A tap opens the details, which are already here, so nothing loads.
//
// No totals over products and no money: packets and kilos don't add up, and the
// app knows no prices.
import type { ReactNode } from "react";
import type { Week as Data } from "../../src/tools/week-output.ts";
import { dayName, ordered, quantity } from "../library/format.ts";
import { Message, Screen } from "../library/Screen.tsx";
import { useToolApp } from "../library/use-tool-app.ts";

const STATUS: Record<Data["low"]["products"][number]["status"], string> = { count_needed: "Count needed", out: "Out of stock", critical: "Critical", low: "Low", near: "Getting low", ok: "OK" };
const KIND: Record<Data["goods"]["pending"][number]["kind"], string> = { damaged: "Damaged", customer_return: "Customer return", supplier_return: "Back to the supplier", count_difference: "Count difference", received: "Received", sold: "Sold" };
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const goods = (g: { quantity: number; unit: string }) => `${quantity(g.quantity)} ${g.unit}`;

/** alarm is in red and stands first. Only for what can't wait: if everything is red, nothing stands out. */
function Part({ title, alarm, head, children }: { title: string; alarm?: string; head: string; children: ReactNode }) {
  return (
    <details className="part">
      <summary>
        <h2>{title}</h2>
        <span className="head">{alarm && <span className="urgent">{alarm}</span>}{alarm && head && ", "}{head}</span>
      </summary>
      <div className="body">{children}</div>
    </details>
  );
}

function Row({ name, value, note, urgent = false }: { name: string; value: string; note?: string | null; urgent?: boolean }) {
  return (
    <li>
      <span>{name}</span><strong>{value}</strong>
      {note && <span className={urgent ? "urgent" : "muted"}>{note}</span>}
    </li>
  );
}

function Sales({ sales }: { sales: Data["sales"] }) {
  const top = sales.products.filter((p) => p.quantity > 0).slice(0, 2).map((p) => `${p.product}: ${goods(p)}`).join(", ");
  return (
    <Part title="Sold this week" head={top || "No sales recorded"}>
      {sales.daysRecorded < 7 && <p className="muted">Sales were recorded on {sales.daysRecorded} of 7 days, so the real figures may be higher.</p>}
      <ul className="rows">
        {sales.products.map((p) => {
          const notes = [...(sales.daysRecordedBefore > 0 ? [`${quantity(p.before)} the week before`] : []), ...(p.daysLeft === null ? [] : [p.daysLeft < 1 ? "the stock lasts less than a day" : `the stock lasts about ${count(p.daysLeft, "day")}`])];
          return <Row key={p.product} name={p.product} value={goods(p)} note={notes.join(" · ")} urgent={p.daysLeft !== null && p.daysLeft < 1} />;
        })}
      </ul>
      {sales.more > 0 && <p className="muted">And {count(sales.more, "more product")}.</p>}
    </Part>
  );
}

function Low({ low: { products, counts } }: { low: Data["low"] }) {
  // Not one that is already on its way.
  const toOrder = products.find((p) => p.openOrders.length === 0);
  return (
    <Part title="Low stock" alarm={counts.low > 0 ? `${count(counts.low, "product")} low or to count` : undefined} head={counts.low > 0 ? "" : "Nothing is low"}>
      <ul className="rows">
        {products.map((p) => <Row key={p.product} name={p.product} value={`${quantity(p.stock)} ${p.unit}`} note={[STATUS[p.status], `Reorder at ${quantity(p.reorderLevel)}`, ...p.openOrders.map((o) => ordered(o, p.unit))].join(" · ")} />)}
      </ul>
      {counts.low + counts.near > products.length && <p className="muted">Ask “what is running out?” for the whole list.</p>}
      {toOrder && <p className="muted">To order one, say for example “order {toOrder.product}”.</p>}
    </Part>
  );
}

function Goods({ goods: { received, damaged, pending, morePending } }: { goods: Data["goods"] }) {
  const head = [
    received.length === 0 ? "Nothing came" : `${count(received.length, "delivered item")}`,
    damaged.length === 0 ? "nothing damaged" : `${count(damaged.length, "product")} damaged`,
    ...(pending.length > 0 ? [`${pending.length}${morePending ? "+" : ""} to check`] : []),
  ].join(", ");
  return (
    <Part title="Goods in and damaged" head={head}>
      {pending.length > 0 && (
        <>
          <h3>Waiting for the manager</h3>
          <ul className="rows">
            {pending.map((r) => <Row key={r.request} name={`${r.request}. ${r.product}`} value={`${r.change > 0 ? "+" : ""}${quantity(r.change)} ${r.unit}`} note={`${KIND[r.kind]}: ${r.reason} (${r.requestedBy})`} />)}
          </ul>
        </>
      )}
      <h3>Came in</h3>
      {received.length === 0 ? <p className="muted">Nothing this week.</p> : <ul className="rows">{received.map((g, i) => <Row key={i} name={g.product} value={goods(g)} note={g.supplier ?? "Without an order"} />)}</ul>}
      <h3>Damaged or expired</h3>
      {damaged.length === 0 ? <p className="muted">Nothing this week.</p> : <ul className="rows">{damaged.map((g) => <Row key={g.product} name={g.product} value={goods(g)} />)}</ul>}
    </Part>
  );
}

function Orders({ orders: { counts, open } }: { orders: Data["orders"] }) {
  // A late order is counted once, as late.
  const words = [[counts.waiting, "to approve"], [counts.approved + counts.partiallyReceived - counts.late, "on the way"]] as const;
  const head = words.filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`).join(", ");
  return (
    <Part title="Purchase orders" alarm={counts.late > 0 ? `${counts.late} late` : undefined} head={head || (counts.late > 0 ? "" : "No open orders")}>
      <ul className="rows">
        {open.map((o) => (
          <li key={o.order}>
            <span>Order {o.order}, {o.supplier}</span><strong>{o.late ? "Late" : o.status === "waiting" ? "To approve" : o.status === "approved" ? "Approved" : "Partly received"}</strong>
            {o.items.map((i) => <span className="muted" key={i.product}>{i.product}: {goods(i)}{i.received > 0 && `, ${quantity(i.received)} came, ${quantity(i.stillToCome)} still to come`}</span>)}
            {o.expectedOn && <span className={o.late ? "urgent" : "muted"}>Expected {dayName(o.expectedOn)}{o.late && o.phone && `. Phone ${o.phone}`}</span>}
          </li>
        ))}
      </ul>
      {counts.waiting + counts.approved + counts.partiallyReceived > open.length && <p className="muted">The first {open.length} are shown.</p>}
      {open.length > 0 && <p className="muted">To open one, say “show order {open[0].order}”.</p>}
    </Part>
  );
}

export function Week() {
  const { data, error } = useToolApp<Data>("stockroom-week");
  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Loading the week…</Message>;
  return (
    <Screen title="This week" note={`${dayName(data.from)} to ${dayName(data.to)}`}>
      <Sales sales={data.sales} />
      <Low low={data.low} />
      <Goods goods={data.goods} />
      <Orders orders={data.orders} />
      <p className="muted">Quantities only. The app has no prices, so it can't show profit.</p>
    </Screen>
  );
}
