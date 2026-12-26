// The screen for get_sales_summary: revenue per month as columns, or per
// product or customer as horizontal bars. Pointing at a bar, or reaching it with
// the Tab key, shows its numbers; the table below holds them all.
import { useState, useSyncExternalStore } from "react";
import type { SalesSummaryOutput } from "../../src/tools/sales-summary-output.ts";
import { useToolApp } from "../shared/use-tool-app.ts";

type Group = SalesSummaryOutput["groups"][number];

const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat("en-US", { notation: "compact" });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-03" as "Mar 2026". */
function monthName(label: string): string {
  const [year, month] = label.split("-");
  return `${MONTHS[Number(month) - 1]} ${year}`;
}

/** The server leaves out months with no orders. On a time axis they are zeros, not gaps to hide. */
function everyMonth(groups: Group[]): Group[] {
  const known = new Map(groups.map((group) => [group.label, group]));
  const last = groups[groups.length - 1].label;
  const all: Group[] = [];
  for (let [year, month] = groups[0].label.split("-").map(Number); ; month === 12 ? (year++, (month = 1)) : month++) {
    const label = `${year}-${String(month).padStart(2, "0")}`;
    all.push(known.get(label) ?? { label, orders: 0, units: 0, revenue: 0 });
    if (label >= last) return all;
  }
}

/** A round number at or above the highest value, in four equal steps. */
function axisTop(highest: number): number {
  const raw = highest / 4;
  const size = 10 ** Math.floor(Math.log10(raw));
  return 4 * size * [1, 2, 2.5, 5, 10].find((step) => step * size >= raw)!;
}

/** True on a phone, where only half as many month names fit. The same width as in widget.css. */
const phone = window.matchMedia("(max-width: 480px)");
function usePhone(): boolean {
  return useSyncExternalStore((changed) => {
    phone.addEventListener("change", changed);
    return () => phone.removeEventListener("change", changed);
  }, () => phone.matches);
}

function Numbers({ group, name }: { group: Group; name: string }) {
  return (
    <>
      <strong>{money.format(group.revenue)}</strong> · {name} · {whole.format(group.orders)} orders · {whole.format(group.units)} units
    </>
  );
}

export function SalesChart() {
  const { data, error } = useToolApp<SalesSummaryOutput>("stockroom-sales-chart");
  const onPhone = usePhone();
  const [picked, setPicked] = useState<Group | null>(null);

  if (error) return <p className="widget error" role="alert">{error}</p>;
  if (!data) return <p className="widget muted" role="status">Loading sales…</p>;
  if (data.groups.length === 0) return <p className="widget muted">No sales in this range.</p>;

  const byMonth = data.groupBy === "month";
  const name = (group: Group) => (byMonth ? monthName(group.label) : group.label);
  const months = byMonth ? everyMonth(data.groups) : [];
  // Sales years apart would make unreadably thin columns: list those as bars.
  const asColumns = byMonth && months.length <= 36;
  const groups = asColumns ? months : data.groups;
  const highest = Math.max(...groups.map((group) => group.revenue));
  const top = highest > 0 ? axisTop(highest) : 1;
  const labelEvery = Math.ceil(groups.length / (onPhone ? 6 : 12));

  const point = (group: Group) => ({
    tabIndex: 0,
    role: "img",
    "aria-label": `${name(group)}: revenue ${money.format(group.revenue)}, ${group.orders} orders, ${group.units} units`,
    onPointerEnter: () => setPicked(group),
    onPointerLeave: () => setPicked(null),
    onFocus: () => setPicked(group),
    onBlur: () => setPicked(null),
  });

  return (
    <main className="widget">
      <h1>Revenue by {data.groupBy}</h1>
      <p className="readout muted">
        <Numbers group={picked ?? { ...data.grandTotal, label: "" }} name={picked ? name(picked) : "all sales in this range"} />
      </p>

      {asColumns ? (
        <>
          <div className="columns">
            {[0, 1, 2, 3, 4].map((step) => (
              <div key={step} className="gridline" style={{ bottom: `${step * 25}%` }}>
                <span>{compact.format((top * step) / 4)}</span>
              </div>
            ))}
            {groups.map((group) => (
              <div key={group.label} className="column" {...point(group)} style={{ height: "100%" }}>
                <i style={{ height: `${(group.revenue / top) * 100}%` }} />
              </div>
            ))}
          </div>
          <div className="months" aria-hidden="true">
            {groups.map((group, index) => {
              const [year, month] = group.label.split("-");
              const shown = index % labelEvery === 0;
              const newYear = groups[index - labelEvery]?.label.slice(0, 4) !== year;
              return <span key={group.label}>{shown && <>{MONTHS[Number(month) - 1]}{newYear && <><br />{year}</>}</>}</span>;
            })}
          </div>
        </>
      ) : (
        groups.map((group, index) => (
          <div key={`${index} ${group.label}`} className="bar" {...point(group)}>
            <span>{name(group)}</span>
            <span className="track">
              <i style={{ width: `calc((100% - 84px) * ${highest > 0 ? group.revenue / highest : 0})` }} />
              <span className="number">{whole.format(group.revenue)}</span>
            </span>
          </div>
        ))
      )}

      {data.totalGroups > data.groups.length && (
        <p className="muted">
          {byMonth ? "The latest" : "The top"} {data.groups.length} of {data.totalGroups} {data.groupBy}s.
        </p>
      )}
      <details>
        <summary>Show the numbers</summary>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">{data.groupBy[0].toUpperCase() + data.groupBy.slice(1)}</th>
                <th scope="col" className="number">Orders</th>
                <th scope="col" className="number">Units</th>
                <th scope="col" className="number">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((group, index) => (
                <tr key={`${index} ${group.label}`}>
                  <td>{name(group)}</td>
                  <td className="number">{whole.format(group.orders)}</td>
                  <td className="number">{whole.format(group.units)}</td>
                  <td className="number">{money.format(group.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </main>
  );
}
