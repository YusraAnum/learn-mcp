// Revenue as bars: columns over time ("trend"), or horizontal bars from big to
// small ("ranking"). Pointing at a bar, or reaching it with the Tab key, shows
// its numbers; the table below holds them all. One series, so one colour.
import { useState, useSyncExternalStore } from "react";
import { DataTable, type Column } from "./DataTable.tsx";
import { compact, money, monthName, MONTHS, whole } from "./format.ts";

export interface Bar {
  label: string;
  revenue: number;
  orders?: number;
  units?: number;
  /** Not a fact yet: drawn as an outline, and called an estimate. */
  estimated?: boolean;
}

interface Props {
  kind: "trend" | "ranking";
  /** What one bar is: "month", "product", "customer". */
  of: string;
  bars: Bar[];
  title?: string;
  note?: string;
  /** Shown above the bars until the user points at one. */
  total?: Omit<Bar, "label">;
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

function Numbers({ bar, name }: { bar: Omit<Bar, "label">; name: string }) {
  return (
    <>
      <strong>{money(bar.revenue)}</strong> · {name}
      {bar.estimated && " · estimate"}
      {bar.orders !== undefined && ` · ${whole(bar.orders)} orders`}
      {bar.units !== undefined && ` · ${whole(bar.units)} units`}
    </>
  );
}

export function Chart({ kind, of, bars, title, note, total }: Props) {
  const onPhone = usePhone();
  const [picked, setPicked] = useState<Bar | null>(null);
  const isMonth = of === "month";
  const name = (bar: Bar) => (isMonth ? monthName(bar.label) : bar.label);
  const highest = Math.max(0, ...bars.map((bar) => bar.revenue));
  const top = highest > 0 ? axisTop(highest) : 1;
  const labelEvery = Math.ceil(bars.length / (onPhone ? 6 : 12));

  const point = (bar: Bar) => ({
    tabIndex: 0,
    role: "img",
    "aria-label": `${name(bar)}: ${bar.estimated ? "estimated " : ""}revenue ${money(bar.revenue)}${bar.orders === undefined ? "" : `, ${bar.orders} orders, ${bar.units} units`}`,
    onPointerEnter: () => setPicked(bar),
    onPointerLeave: () => setPicked(null),
    onFocus: () => setPicked(bar),
    onBlur: () => setPicked(null),
  });

  const columns: Column<Bar>[] = [
    { title: of[0].toUpperCase() + of.slice(1), cell: (bar) => <>{name(bar)}{bar.estimated && " (estimate)"}</> },
    ...(bars.some((bar) => bar.orders !== undefined)
      ? [
          { title: "Orders", number: true, cell: (bar: Bar) => (bar.orders === undefined ? "" : whole(bar.orders)) },
          { title: "Units", number: true, cell: (bar: Bar) => (bar.units === undefined ? "" : whole(bar.units)) },
        ]
      : []),
    { title: "Revenue", number: true, cell: (bar) => money(bar.revenue) },
  ];

  return (
    <section className="chart">
      {title && <h2>{title}</h2>}
      <p className="readout muted">
        {picked ? <Numbers bar={picked} name={name(picked)} /> : total ? <Numbers bar={total} name="all sales in this range" /> : "Point at a bar to see its numbers."}
      </p>

      {kind === "trend" ? (
        <>
          <div className="columns">
            {[0, 1, 2, 3, 4].map((step) => (
              <div key={step} className="gridline" style={{ bottom: `${step * 25}%` }}>
                <span>{compact((top * step) / 4)}</span>
              </div>
            ))}
            {bars.map((bar) => (
              <div key={bar.label} className="column" {...point(bar)} style={{ height: "100%" }}>
                <i className={bar.estimated ? "estimated" : undefined} style={{ height: `${(bar.revenue / top) * 100}%` }} />
              </div>
            ))}
          </div>
          <div className="months" aria-hidden="true">
            {bars.map((bar, index) => {
              const [year, month] = bar.label.split("-");
              const shown = index % labelEvery === 0;
              const newYear = bars[index - labelEvery]?.label.slice(0, 4) !== year;
              return <span key={bar.label}>{shown && <>{MONTHS[Number(month) - 1]}{newYear && <><br />{year}</>}</>}</span>;
            })}
          </div>
        </>
      ) : (
        bars.map((bar, index) => (
          <div key={`${index} ${bar.label}`} className="bar" {...point(bar)}>
            <span>{name(bar)}</span>
            <span className="track">
              <i style={{ width: `calc((100% - 84px) * ${highest > 0 ? bar.revenue / highest : 0})` }} />
              <span className="number">{whole(bar.revenue)}</span>
            </span>
          </div>
        ))
      )}

      {note && <p className="muted">{note}</p>}
      <details>
        <summary>Show the numbers</summary>
        <DataTable columns={columns} rows={bars} rowKey={(bar, index) => `${index} ${bar.label}`} />
      </details>
    </section>
  );
}
