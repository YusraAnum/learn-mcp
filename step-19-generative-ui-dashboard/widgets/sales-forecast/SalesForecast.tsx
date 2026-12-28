// The screen for get_sales_forecast: the estimate, always called one, beside the
// real months it was worked out from.
import type { ForecastOutput } from "../../src/tools/forecast-output.ts";
import { Chart, type Bar } from "../library/Chart.tsx";
import { money, monthName } from "../library/format.ts";
import { KpiCard, KpiRow } from "../library/KpiCard.tsx";
import { Message, Screen } from "../library/Screen.tsx";
import { useToolApp } from "../library/use-tool-app.ts";

export function SalesForecast() {
  const { data, error } = useToolApp<ForecastOutput>("stockroom-sales-forecast");
  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Working out an estimate…</Message>;
  const { estimate, history, low, high } = data;
  if (estimate.length === 0) return <Message>{data.note}</Message>;

  const [first] = estimate;
  const last = estimate[estimate.length - 1];
  // The month that isn't over yet is left out on purpose, and the chart says so.
  const bars: Bar[] = [...history, ...estimate.map((month) => ({ ...month, estimated: true }))];
  return (
    <Screen title={`Sales estimate, ${monthName(first.label)}${last === first ? "" : ` to ${monthName(last.label)}`}`} note={<>Amounts in {data.currency}.</>}>
      <KpiRow>
        <KpiCard title={last === first ? "Estimated revenue" : "Estimated revenue a month"} value={`about ${money(first.revenue)}`} />
        {low !== null && high !== null && <KpiCard title="Those months ranged" value={`${money(low)} to ${money(high)}`} />}
      </KpiRow>
      <p>{data.note}</p>
      <Chart kind="trend" of="month" bars={bars} note="Outlined bars are estimates. This month isn't shown, because it isn't over yet." />
    </Screen>
  );
}
