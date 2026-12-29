// What we agreed with Stripe, for the server and for scripts/stripe-setup.ts,
// which asks Stripe to send exactly these messages in exactly this version.

/** Pinned, so Stripe's next version can't change an answer under us. */
export const STRIPE_VERSION = "2026-12-16.endive";
export const WEBHOOK_PATH = "/billing/stripe";
export const WEBHOOK_EVENTS = ["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"];
