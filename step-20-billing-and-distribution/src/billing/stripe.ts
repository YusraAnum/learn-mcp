// The only code that talks to Stripe, and the only code that holds its two
// secrets: the API key and the one that signs Stripe's messages to us.
//
// Plain requests instead of Stripe's library: we need five calls, and a learner
// can read all of them here. Card details never come near this server: the user
// types them on Stripe's own page.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { returnUrl } from "./links";
import type { PaidPlan } from "./plans";
import { STRIPE_VERSION } from "./stripe-contract";

const API = "https://api.stripe.com/v1";
const TIMEOUT_MS = 10_000;
const CHECKOUT_SECONDS = 31 * 60; // Stripe's shortest is 30 minutes
const SIGNATURE_SECONDS = 300;

interface Settings {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_PRO: string;
  STRIPE_PRICE_TEAM: string;
  STRIPE_PORTAL: string;
}
const settings = () => env as unknown as Settings;

/** Stripe said no, or didn't answer. The message holds its short code only, never what we sent. */
export class StripeError extends Error {
  constructor(readonly code: string) {
    super(`Stripe: ${code}`);
    this.name = "StripeError";
  }
}

async function stripe<T>(answer: z.ZodType<T>, method: "GET" | "POST", path: string, params: Record<string, string> = {}, repeatKey?: string): Promise<T> {
  const key = settings().STRIPE_SECRET_KEY ?? "";
  // This bootcamp uses test money only. A live key stops here, before any request.
  if (!/^(sk|rk)_test_/.test(key)) throw new StripeError("not_a_test_key");
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        "Stripe-Version": STRIPE_VERSION,
        // The same key again gives the same result, not a second one.
        ...(repeatKey && { "Idempotency-Key": repeatKey }),
      },
      ...(method === "POST" && { body: new URLSearchParams(params) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new StripeError("no_answer");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const { error } = (body ?? {}) as { error?: { code?: string; type?: string } };
    throw new StripeError(error?.code ?? error?.type ?? `http_${response.status}`);
  }
  const parsed = answer.safeParse(body);
  if (!parsed.success) throw new StripeError("unexpected_answer");
  return parsed.data;
}

// --- Prices ------------------------------------------------------------------------

const priceOf = (plan: PaidPlan): string => (plan === "pro" ? settings().STRIPE_PRICE_PRO : settings().STRIPE_PRICE_TEAM);
function planOf(price: string): PaidPlan {
  const plan = (["pro", "team"] as const).find((p) => priceOf(p) === price);
  if (!plan) throw new StripeError("unknown_price"); // never guess what someone paid for
  return plan;
}

// --- Payment pages -------------------------------------------------------------------

const page = z.object({ id: z.string(), url: z.url({ protocol: /^https$/ }) });

export interface CheckoutPage {
  id: string;
  url: string;
  expiresAt: Date;
}

/** A page to start a subscription. It names no company: we remember whose it is ourselves. */
export async function createCheckout(plan: PaidPlan, customer: string | null, repeatKey: string): Promise<CheckoutPage> {
  const expires = Math.floor(Date.now() / 1000) + CHECKOUT_SECONDS;
  const { id, url } = await stripe(page, "POST", "/checkout/sessions", {
    mode: "subscription",
    "line_items[0][price]": priceOf(plan),
    "line_items[0][quantity]": "1",
    "allowed_payment_method_types[0]": "card", // paid at once or not at all
    ...(customer && { customer }),
    success_url: returnUrl("done"),
    cancel_url: returnUrl("cancelled"),
    expires_at: String(expires),
  }, repeatKey);
  return { id, url, expiresAt: new Date(expires * 1000) };
}

/** Closes a payment page nobody paid on, so a company can't pay twice. Says if it was already paid. */
export async function closeCheckout(id: string): Promise<"closed" | "paid"> {
  const { status } = await stripe(z.object({ status: z.enum(["open", "complete", "expired"]) }), "GET", `/checkout/sessions/${encodeURIComponent(id)}`);
  if (status === "complete") return "paid";
  if (status === "open") await stripe(z.object({ id: z.string() }), "POST", `/checkout/sessions/${encodeURIComponent(id)}/expire`);
  return "closed";
}

/**
 * Stripe's own page for a subscription that already runs. A second payment page
 * would start a second subscription, so a change of plan goes through here.
 * Without a goal it opens on the overview, for a card that no longer works.
 */
export async function createPortal(customer: string, subscription: string, goal: PaidPlan | "free" | null): Promise<string> {
  const flow: Record<string, string> = goal === null ? {} : {
    "flow_data[after_completion][type]": "redirect",
    "flow_data[after_completion][redirect][return_url]": returnUrl("done"),
  };
  if (goal === "free") {
    flow["flow_data[type]"] = "subscription_cancel";
    flow["flow_data[subscription_cancel][subscription]"] = subscription;
  } else if (goal !== null) {
    const { itemId } = await readSubscription(subscription);
    flow["flow_data[type]"] = "subscription_update_confirm";
    flow["flow_data[subscription_update_confirm][subscription]"] = subscription;
    flow["flow_data[subscription_update_confirm][items][0][id]"] = itemId;
    flow["flow_data[subscription_update_confirm][items][0][price]"] = priceOf(goal);
    flow["flow_data[subscription_update_confirm][items][0][quantity]"] = "1";
  }
  return (await stripe(page, "POST", "/billing_portal/sessions", { customer, configuration: settings().STRIPE_PORTAL, return_url: returnUrl("done"), ...flow })).url;
}

// --- Subscriptions -------------------------------------------------------------------

const seconds = z.number().int().nullish();
export const subscriptionSchema = z.object({
  id: z.string(),
  customer: z.string(),
  status: z.string(),
  cancel_at: seconds,
  cancel_at_period_end: z.boolean().nullish(),
  items: z.object({ data: z.array(z.object({ id: z.string(), current_period_end: seconds, price: z.object({ id: z.string() }) })).min(1) }),
});

export interface Subscription {
  id: string;
  customer: string;
  itemId: string;
  /** The plan it pays for. */
  plan: PaidPlan;
  status: "active" | "past_due" | "unpaid" | "ended";
  renewsAt: Date | null;
  endsAt: Date | null;
}

const date = (value: number | null | undefined) => (value ? new Date(value * 1000) : null);

export function toSubscription(raw: z.infer<typeof subscriptionSchema>): Subscription {
  const [item] = raw.items.data;
  const renewsAt = date(item.current_period_end);
  return {
    id: raw.id,
    customer: raw.customer,
    itemId: item.id,
    plan: planOf(item.price.id),
    status:
      raw.status === "active" || raw.status === "trialing" ? "active"
      : raw.status === "past_due" ? "past_due" // Stripe is still trying the card
      : raw.status === "canceled" || raw.status === "incomplete_expired" ? "ended"
      : "unpaid", // unpaid, paused, incomplete, and anything new: not paid for until we know better
    renewsAt,
    endsAt: date(raw.cancel_at) ?? (raw.cancel_at_period_end ? renewsAt : null),
  };
}

export const readSubscription = async (id: string): Promise<Subscription> => toSubscription(await stripe(subscriptionSchema, "GET", `/subscriptions/${encodeURIComponent(id)}`));

// --- Stripe's signature ----------------------------------------------------------------

/** True only if Stripe signed exactly this body in the last 5 minutes. */
export async function signedByStripe(header: string | null, body: string, now = Date.now()): Promise<boolean> {
  const secret = settings().STRIPE_WEBHOOK_SECRET ?? "";
  if (!secret.startsWith("whsec_") || !header) return false;
  const parts = header.split(",").map((part) => part.trim().split("=", 2));
  const time = parts.find(([name]) => name === "t")?.[1] ?? "";
  if (!/^\d{1,12}$/.test(time) || Math.abs(now / 1000 - Number(time)) > SIGNATURE_SECONDS) return false;
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", text.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  // There can be two while the secret is being replaced. verify() compares in constant time.
  for (const [name, value = ""] of parts) {
    if (name !== "v1" || !/^[0-9a-f]{64}$/.test(value)) continue;
    const signature = Uint8Array.from(value.match(/../g)!, (byte) => parseInt(byte, 16));
    if (await crypto.subtle.verify("HMAC", key, signature, text.encode(`${time}.${body}`))) return true;
  }
  return false;
}
