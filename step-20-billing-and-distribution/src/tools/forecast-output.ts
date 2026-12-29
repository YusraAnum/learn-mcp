// What get_sales_forecast returns. In a file of its own because the forecast
// (widgets/sales-forecast) uses the same type and must not pull in server code.
import { z } from "zod";

const month = z.object({ label: z.string(), revenue: z.number() });

export const forecastOutput = z.object({
  currency: z.string(),
  /** The finished months that the chart shows, oldest first. */
  history: z.array(month),
  /** The months the estimate is worked out from. Empty when there are too few. */
  basis: z.array(month),
  /** The months ahead. Empty when there are too few to work from. */
  estimate: z.array(month),
  /** The lowest and highest of the basis months: how far apart real months were. */
  low: z.number().nullable(),
  high: z.number().nullable(),
  /** How it was worked out, or why there is no estimate. */
  note: z.string(),
});
export type ForecastOutput = z.infer<typeof forecastOutput>;
