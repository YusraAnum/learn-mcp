// The screen for get_sales_summary: one chart. Revenue per month as columns, or
// per product or customer as horizontal bars.
import type { SalesSummaryOutput } from "../../src/tools/sales-summary-output.ts";
import { Chart } from "../library/Chart.tsx";
import { Message, Screen } from "../library/Screen.tsx";
import { useToolApp } from "../library/use-tool-app.ts";

type Group = SalesSummaryOutput["groups"][number];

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

export function SalesChart() {
  const { data, error } = useToolApp<SalesSummaryOutput>("stockroom-sales-chart");
  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Loading sales…</Message>;
  if (data.groups.length === 0) return <Message>No sales in this range.</Message>;

  const byMonth = data.groupBy === "month";
  const months = byMonth ? everyMonth(data.groups) : [];
  // Sales years apart would make unreadably thin columns: list those as bars.
  const trend = byMonth && months.length <= 36;
  const cut = data.totalGroups > data.groups.length ? `${byMonth ? "The latest" : "The top"} ${data.groups.length} of ${data.totalGroups} ${data.groupBy}s.` : undefined;
  return (
    <Screen title={`Revenue by ${data.groupBy}`} note={<>Amounts in {data.currency}.</>}>
      <Chart kind={trend ? "trend" : "ranking"} of={data.groupBy} bars={trend ? months : data.groups} total={data.grandTotal} note={cut} />
    </Screen>
  );
}
