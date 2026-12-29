// A stand-in for Stripe. It answers the five requests the server makes, as
// Stripe's documentation says it would, and signs messages with the test secret.
// No test reaches the real one.
import { SELF } from "cloudflare:test";
import { vi } from "vitest";
import { BASE } from "./mcp-client";

export const SECRET = "whsec_test_only_not_a_real_secret"; // the one in vitest.config.ts
const PRICES = { pro: "price_local_pro", team: "price_local_team" };
const random = () => crypto.randomUUID().replaceAll("-", "");

interface Session { id: string; status: "open" | "complete" | "expired"; price: string }
export interface Sub { id: string; customer: string; status: string; cancel_at: number | null; cancel_at_period_end: boolean; items: { data: { id: string; current_period_end: number; price: { id: string } }[] } }

export class FakeStripe {
  sessions = new Map<string, Session>();
  subscriptions = new Map<string, Sub>();
  /** Every request the server made, to look at what it sent. */
  requests: { method: string; path: string; params: Record<string, string>; headers: Headers }[] = [];
  down = false;

  start(): this {
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return url.hostname === "api.stripe.com" ? this.answer(url, init) : real(input, init);
    });
    return this;
  }

  private async answer(url: URL, init: RequestInit = {}): Promise<Response> {
    if (this.down) throw new TypeError("no connection");
    const path = url.pathname.replace("/v1", "");
    const params = Object.fromEntries(new URLSearchParams(String(init.body ?? "")));
    this.requests.push({ method: init.method ?? "GET", path, params, headers: new Headers(init.headers) });
    if (path === "/checkout/sessions") {
      // Stripe dropped this parameter; the sandbox refused it on 29 December 2026.
      if ("payment_method_types[0]" in params) return Response.json({ error: { type: "invalid_request_error" } }, { status: 400 });
      const id = `cs_test_${random()}`;
      this.sessions.set(id, { id, status: "open", price: params["line_items[0][price]"] });
      return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}` });
    }
    if (path === "/billing_portal/sessions") return Response.json({ id: `bps_${random()}`, url: `https://billing.stripe.com/p/session/${random()}` });
    const [, kind, id, action] = /^\/(checkout\/sessions|subscriptions)\/([^/]+)(\/expire)?$/.exec(path) ?? [];
    const found = kind === "subscriptions" ? this.subscriptions.get(id) : this.sessions.get(id);
    if (!found) return Response.json({ error: { code: "resource_missing" } }, { status: 404 });
    if (action) (found as Session).status = "expired";
    return Response.json(found);
  }

  /** The user pays on a payment page. Returns the new subscription and Stripe's message about it. */
  pay(sessionId: string, extra: Record<string, unknown> = {}): { sub: Sub; event: StripeEvent } {
    const session = this.sessions.get(sessionId)!;
    session.status = "complete";
    const sub = this.subscribe(session.price === PRICES.team ? "team" : "pro");
    return { sub, event: eventOf("checkout.session.completed", { id: sessionId, object: "checkout.session", mode: "subscription", payment_status: "paid", customer: sub.customer, subscription: sub.id, ...extra }) };
  }

  subscribe(plan: "pro" | "team", id = `sub_${random()}`, customer = `cus_${random()}`): Sub {
    const sub: Sub = { id, customer, status: "active", cancel_at: null, cancel_at_period_end: false, items: { data: [{ id: `si_${random()}`, current_period_end: now() + 30 * 86_400, price: { id: PRICES[plan] } }] } };
    this.subscriptions.set(sub.id, sub);
    return sub;
  }
}

export const now = () => Math.floor(Date.now() / 1000);
export const withPlan = (sub: Sub, plan: "pro" | "team"): Sub => ({ ...sub, items: { data: [{ ...sub.items.data[0], price: { id: PRICES[plan] } }] } });

export interface StripeEvent { id: string; type: string; created: number; livemode: boolean; data: { object: unknown } }
export const eventOf = (type: string, object: unknown, created = now()): StripeEvent => ({ id: `evt_${random()}`, type, created, livemode: false, data: { object } });

export async function signature(body: string, secret = SECRET, time = now()): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${time}.${body}`)));
  return `t=${time},v1=${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Sends a message to the server, signed as Stripe would unless told otherwise. */
export async function send(event: StripeEvent | string, header?: string | null): Promise<{ status: number; outcome?: string }> {
  const body = typeof event === "string" ? event : JSON.stringify(event);
  const signed = header === undefined ? await signature(body) : header;
  const res = await SELF.fetch(`${BASE}/billing/stripe`, { method: "POST", headers: { "Content-Type": "application/json", ...(signed !== null && { "Stripe-Signature": signed }) }, body });
  return { status: res.status, outcome: ((await res.json()) as { outcome?: string }).outcome };
}
