// The screen for show_sales_dashboard: the parts that the model picked for the
// question, in the order it named them. It shows what the server worked out and
// adds nothing of its own.
import type { DashboardOutput } from "../../src/tools/dashboard-output.ts";
import { Chart } from "../library/Chart.tsx";
import { change, dayName, money, whole } from "../library/format.ts";
import { KpiCard, KpiRow } from "../library/KpiCard.tsx";
import { Message, Screen } from "../library/Screen.tsx";
import { useToolApp } from "../library/use-tool-app.ts";

const period = (from: string, to: string) => `${dayName(from)} to ${dayName(to)}`;

function Cards({ totals, kpis }: { totals: DashboardOutput["totals"]; kpis: NonNullable<DashboardOutput["kpis"]> }) {
  const { before, target } = kpis;
  return (
    <section>
      <KpiRow>
        <KpiCard title="Revenue" value={money(totals.revenue)} note={change(totals.revenue, before.revenue)} />
        <KpiCard title="Orders" value={whole(totals.orders)} note={change(totals.orders, before.orders)} />
        <KpiCard title="Units" value={whole(totals.units)} note={change(totals.units, before.units)} />
        {totals.averageOrder !== null && <KpiCard title="Average order" value={money(totals.averageOrder)} note={change(totals.averageOrder, before.averageOrder ?? 0)} />}
        {target && <KpiCard title={`Months at ${whole(target.monthly)} target`} value={target.monthsCounted ? `${target.monthsReached} of ${target.monthsCounted}` : "No full month yet"} />}
      </KpiRow>
      <p className="muted">Compared with {period(before.from, before.to)}.</p>
    </section>
  );
}

function Ranking({ title, of, ranking }: { title: string; of: string; ranking: NonNullable<DashboardOutput["products"]> }) {
  const { groups, totalGroups } = ranking;
  return <Chart kind="ranking" title={title} of={of} bars={groups} note={totalGroups > groups.length ? `The top ${groups.length} of ${totalGroups} ${of}s.` : undefined} />;
}

export function SalesDashboard() {
  const { data, error } = useToolApp<DashboardOutput>("stockroom-sales-dashboard");
  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Loading sales…</Message>;
  if (data.totals.orders === 0) return <Message>No sales from {period(data.from, data.to)}.</Message>;

  const parts: Record<DashboardOutput["sections"][number], React.ReactNode> = {
    kpis: data.kpis && <Cards key="kpis" totals={data.totals} kpis={data.kpis} />,
    trend: data.trend && <Chart key="trend" kind="trend" title="Revenue by month" of="month" bars={data.trend} total={data.totals} />,
    products: data.products && <Ranking key="products" title="Top products" of="product" ranking={data.products} />,
    customers: data.customers && <Ranking key="customers" title="Top customers" of="customer" ranking={data.customers} />,
  };
  return (
    <Screen title={`Sales, ${period(data.from, data.to)}`} note={<>Amounts in {data.currency}.{data.unfinished && " This period isn't over yet, so these are the figures so far."}</>}>
      <div className="parts">{data.sections.map((section) => parts[section])}</div>
    </Screen>
  );
}
