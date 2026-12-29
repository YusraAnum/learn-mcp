// What travels on the events queue, and the only code that puts it there.
//
// Every message carries the tenant envelope and an ID, never the event's data:
// the consumer reads that from the company's own database. So a message with a
// wrong company finds nothing.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { inSpan, whose } from "../observability/spans";
import { tenantEnvelopeSchema, toEnvelope } from "../tenant/names";

export const eventMessageSchema = z.discriminatedUnion("kind", [
  /** Something happened: find who subscribed. The envelope is whoever caused it. */
  z.strictObject({ kind: z.literal("event"), tenant: tenantEnvelopeSchema, eventId: z.string().regex(/^evt_[0-9a-f]{32}$/) }),
  /** Bring one subscription up to date. The envelope is the subscriber. */
  z.strictObject({ kind: z.literal("subscription"), tenant: tenantEnvelopeSchema, subscriptionId: z.string().regex(/^sub_[0-9a-f]{32}$/) }),
  /** Someone was removed from the company: end their subscriptions. */
  z.strictObject({ kind: z.literal("member_removed"), tenant: tenantEnvelopeSchema }),
]);
export type EventMessage = z.infer<typeof eventMessageSchema>;

/** At most 100 at a time, the limit of sendBatch. */
export async function sendMessages(messages: EventMessage[]): Promise<void> {
  const queue = (env as unknown as { SALES_EVENTS: Queue<EventMessage> }).SALES_EVENTS;
  if (messages.length === 0) return;
  await inSpan("queue send events", { ...whose(messages[0].tenant), "queue.messages": messages.length }, async () => {
    for (let i = 0; i < messages.length; i += 100) {
      // toEnvelope: only the three fields travel, whatever object was passed in.
      await queue.sendBatch(messages.slice(i, i + 100).map((message) => ({ body: { ...message, tenant: toEnvelope(message.tenant) } })));
    }
  });
}
