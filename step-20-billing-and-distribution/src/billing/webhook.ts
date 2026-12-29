// POST /billing/stripe: Stripe tells us that somebody paid, changed or cancelled.
// This is the ONLY way a company's plan changes. The browser coming back from
// the payment page, the chat and the model change nothing.
//
// Anyone can send a request here, so in this order:
//   1. Stripe's signature, over the exact bytes. Without it nothing is read.
//   2. Whose message is it? From the record we made when we opened the payment
//      page, never from anything in the message such as its metadata.
//   3. Only then, as that company, the change (src/billing/store.ts).
//
// 200 means "dealt with, don't send it again". Anything else makes Stripe send
// it again later, for up to 3 days.
import { z } from "zod";
import { findStripeCompany, forBilling } from "../db";
import { withLimitedBody } from "../security/limits";
import { applyChange } from "./store";
import { WEBHOOK_EVENTS } from "./stripe-contract";
import { readSubscription, signedByStripe, subscriptionSchema, toSubscription, type Subscription } from "./stripe";

const eventSchema = z.object({ id: z.string().min(1).max(255), type: z.string(), created: z.number().int().positive(), livemode: z.boolean(), data: z.object({ object: z.unknown() }) });
const checkoutSchema = z.object({ id: z.string(), mode: z.string(), payment_status: z.string(), subscription: z.string().nullable() });

const done = (what: string) => Response.json({ received: true, outcome: what });
const refuse = (status: number, message: string) => Response.json({ error: message }, { status });

export async function stripeWebhook(original: Request): Promise<Response> {
  if (original.method !== "POST") return refuse(405, "Only POST.");
  const request = await withLimitedBody(original);
  if (request instanceof Response) return request;
  const body = await request.text();
  if (!(await signedByStripe(request.headers.get("Stripe-Signature"), body))) return refuse(400, "Not signed by Stripe.");

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return refuse(400, "Not JSON.");
  }
  const event = eventSchema.safeParse(json);
  if (!event.success) return refuse(400, "Not a Stripe event.");
  const { id, type, created, livemode } = event.data;
  if (livemode) return log("ignored", { id, type, why: "real money, but this server is for tests" });
  if (!WEBHOOK_EVENTS.includes(type)) return done("ignored");

  // If anything below throws, the Worker answers 500 and Stripe tries again.
  try {
    let checkout: string | null = null;
    let route: string;
    let subscription: () => Promise<Subscription>;
    if (type === "checkout.session.completed") {
      const paid = checkoutSchema.parse(event.data.data.object);
      if (paid.mode !== "subscription" || !paid.subscription || paid.payment_status === "unpaid") return log("ignored", { id, type, why: "not a paid subscription" });
      const { subscription: subscriptionId } = paid;
      route = checkout = paid.id;
      // This message doesn't say what was bought. Stripe does, when we ask.
      subscription = () => readSubscription(subscriptionId);
    } else {
      const raw = subscriptionSchema.parse(event.data.data.object);
      route = raw.id;
      subscription = async () => toSubscription(raw);
    }

    const orgId = await findStripeCompany(route);
    if (!orgId) {
      // We save every payment page before anyone sees it, so this one isn't ours.
      if (checkout) return log("unknown", { id, type });
      // A change can overtake the message that the first payment was made. Later, please.
      log("not yet", { id, type });
      return refuse(409, "This subscription isn't known yet.");
    }
    const change = { eventId: id, type, happenedAt: new Date(created * 1000), checkout, subscription: await subscription() };
    const outcome = await forBilling(orgId, (db) => applyChange(db, orgId, change), { write: true });
    return log(outcome, { id, type, org: orgId });
  } catch (error) {
    // The name and code only: a message could hold what somebody typed.
    const { name, code } = error as { name?: string; code?: string };
    console.error(JSON.stringify({ event: "stripe_failed", stripeEvent: id, type, error: name, code }));
    return refuse(500, "Please send it again.");
  }
}

function log(outcome: string, about: { id: string; type: string; org?: string; why?: string }): Response {
  const { id, ...rest } = about;
  console.log(JSON.stringify({ event: "stripe_event", stripeEvent: id, ...rest, outcome }));
  return done(outcome);
}
