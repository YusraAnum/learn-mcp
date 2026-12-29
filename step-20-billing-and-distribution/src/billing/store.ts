// The SQL of plans and payments. Every function names the company in every
// statement and has row-level security behind it. All of it is in the shared
// database (migration 0017), through forBilling() in src/db.ts.
import { forBilling, type Db } from "../db";
import type { PaidPlan, Plan } from "./plans";
import type { CheckoutPage, Subscription } from "./stripe";

export interface Billing {
  plan: Plan;
  status: "none" | "active" | "past_due" | "unpaid" | "ended";
  customer: string | null;
  subscription: string | null;
  renewsAt: Date | null;
  endsAt: Date | null;
  lastEventAt: Date | null;
}
const NONE: Billing = { plan: "free", status: "none", customer: null, subscription: null, renewsAt: null, endsAt: null, lastEventAt: null };
const COLUMNS = `plan, status, stripe_customer_id AS customer, stripe_subscription_id AS subscription, renews_at AS "renewsAt", ends_at AS "endsAt", last_event_at AS "lastEventAt"`;

export async function findBilling(db: Db, orgId: string): Promise<Billing> {
  const [row] = await db.query<Billing>(`SELECT ${COLUMNS} FROM company_billing WHERE org_id = $1`, [orgId]);
  return row ?? NONE;
}
export const readBilling = (orgId: string): Promise<Billing> => forBilling(orgId, (db) => findBilling(db, orgId));

/** The payment pages of this company that someone could still pay on. */
export async function openCheckouts(db: Db, orgId: string): Promise<string[]> {
  return (await db.query<{ id: string }>("SELECT session_id AS id FROM checkout_sessions WHERE org_id = $1 AND completed_at IS NULL AND expires_at > now()", [orgId])).map((row) => row.id);
}

/** Whose payment page this is. Written before the user gets its address, so Stripe's message always finds it. */
export async function saveCheckout(db: Db, orgId: string, userId: string, plan: PaidPlan, { id, expiresAt }: CheckoutPage): Promise<void> {
  await db.query("INSERT INTO checkout_sessions (org_id, session_id, plan, created_by, expires_at) VALUES ($1, $2, $3, $4, $5)", [orgId, id, plan, userId, expiresAt]);
  await db.query("INSERT INTO stripe_routes (org_id, stripe_id) VALUES ($1, $2)", [orgId, id]);
}

export interface StripeChange {
  eventId: string;
  type: string;
  /** When it happened at Stripe. */
  happenedAt: Date;
  /** The payment page it completes, if it does. Only that may bring in a new subscription. */
  checkout: string | null;
  subscription: Subscription;
}
export type ChangeOutcome = "applied" | "older" | "other_subscription" | "duplicate";

/**
 * Applies one message from Stripe, once. The company's row is locked first, so
 * two copies arriving together take turns and the second finds the first.
 */
export async function applyChange(db: Db, orgId: string, change: StripeChange): Promise<ChangeOutcome> {
  const { eventId, type, happenedAt, checkout, subscription: sub } = change;
  await db.query("INSERT INTO company_billing (org_id) VALUES ($1) ON CONFLICT DO NOTHING", [orgId]);
  const [now] = await db.query<Billing>(`SELECT ${COLUMNS} FROM company_billing WHERE org_id = $1 FOR UPDATE`, [orgId]);
  if ((await db.query("SELECT 1 FROM stripe_events WHERE org_id = $1 AND event_id = $2", [orgId, eventId])).length > 0) return "duplicate";

  const outcome =
    checkout === null && sub.id !== now.subscription ? "other_subscription"
    : now.lastEventAt !== null && happenedAt < now.lastEventAt ? "older"
    : "applied";
  if (outcome === "applied") {
    const paid = sub.status === "active" || sub.status === "past_due";
    if (checkout !== null && now.subscription !== null && now.subscription !== sub.id && now.status !== "ended") {
      // Should be impossible (openCheckouts, createPortal). A person must refund one.
      console.error(JSON.stringify({ event: "billing_two_subscriptions", org: orgId, stripeEvent: eventId }));
    }
    await db.query(
      `UPDATE company_billing SET plan = $2, status = $3, stripe_customer_id = $4, stripe_subscription_id = $5,
         renews_at = $6, ends_at = $7, last_event_at = $8, updated_at = now() WHERE org_id = $1`,
      [orgId, paid ? sub.plan : "free", sub.status, sub.customer, sub.id, sub.renewsAt, sub.endsAt, happenedAt],
    );
  }
  if (checkout !== null) {
    await db.query("UPDATE checkout_sessions SET completed_at = now() WHERE org_id = $1 AND session_id = $2 AND completed_at IS NULL", [orgId, checkout]);
    // From now on Stripe's messages name the subscription, not the payment page.
    await db.query("INSERT INTO stripe_routes (org_id, stripe_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [orgId, sub.id]);
  }
  await db.query("INSERT INTO stripe_events (org_id, event_id, type, happened_at, outcome) VALUES ($1, $2, $3, $4, $5)", [orgId, eventId, type, happenedAt, outcome]);
  return outcome;
}
