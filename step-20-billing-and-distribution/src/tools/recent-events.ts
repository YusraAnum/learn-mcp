// list_recent_events: the same events as the Events extension, for a client
// that doesn't support it. The user asks "anything new?", and the model reads.
import { z } from "zod";
import { forTenant } from "../db";
import { EVENT_NAMES, orderCreated, thresholdReached } from "../events/definitions";
import { recentEvents as readRecent } from "../events/outbox";
import type { TenantContext } from "../tenant/context";
import { DATA_NOTICE, quoted } from "../security/text";

export const recentEventsInput = z.object({
  name: z.enum(EVENT_NAMES).optional().describe("Only this kind of event. Leave out for both."),
  after: z.string().regex(/^evt_[0-9a-f]{32}$/).optional().describe("The eventId of the newest event you already showed the user: only newer ones are returned."),
  limit: z.number().int().min(1).max(50).default(10).describe("How many, newest first. Default 10."),
});

export const recentEventsOutput = z.object({
  events: z.array(
    z.object({
      eventId: z.string(),
      name: z.enum(EVENT_NAMES),
      timestamp: z.string(),
      data: z.union([orderCreated, thresholdReached]),
    }),
  ),
  /** True if there are older ones that weren't returned. */
  hasMore: z.boolean(),
});
export type RecentEvents = z.infer<typeof recentEventsOutput>;

export async function recentEvents(tenant: TenantContext, input: z.infer<typeof recentEventsInput>): Promise<RecentEvents> {
  const found = await forTenant(tenant, (db) => readRecent(db, tenant.orgId, { ...input, limit: input.limit + 1 }));
  const events = found.slice(0, input.limit).map(({ eventId, name, timestamp, data }) => ({ eventId, name, timestamp, data }));
  return recentEventsOutput.parse({ events, hasMore: found.length > input.limit });
}

export function recentEventsText({ events, hasMore }: RecentEvents): string {
  if (events.length === 0) return "No new events. An event is recorded when an order is saved, or when a month's sales pass the company's monthly sales target.";
  const lines = events.map(({ eventId, timestamp, data }) =>
    "orderId" in data
      ? `- ${timestamp}: order ${data.orderId} for ${quoted(data.customer)}, total ${data.total.toFixed(2)} (${eventId})`
      : `- ${timestamp}: sales of ${data.month} passed the target of ${data.threshold.toFixed(2)} and stood at ${data.total.toFixed(2)} (${eventId})`,
  );
  const target = events.some(({ data }) => "month" in data) ? "\nA target was passed: offer to show why with get_sales_summary for that month (a chart), or to prepare a full report with generate_sales_report. Wait for the user's answer before starting a report." : "";
  return `${lines.join("\n")}${hasMore ? "\nThere are older events too." : ""}${target}${DATA_NOTICE}`;
}
