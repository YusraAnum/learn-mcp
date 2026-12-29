// Makes what the server needs in Stripe's TEST mode, once:
//   npm run stripe:setup
//
//   1. two products with a monthly price: Pro and Team, from src/billing/plans.ts
//   2. the settings of Stripe's own page where a customer changes or cancels
//   3. the webhook: where Stripe sends its messages, and which ones
//
// The key comes from .env.stripe, which git ignores. The secret of the webhook
// is written into the same file and never shown. The IDs that are printed are
// not secret: they go into environments.ts.
//
// Safe to run again: it looks for each thing first and makes only what is missing.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { environments } from "../environments.ts";
import { PLANS, type PaidPlan } from "../src/billing/plans.ts";
import { STRIPE_VERSION, WEBHOOK_EVENTS, WEBHOOK_PATH } from "../src/billing/stripe-contract.ts";

const FILE = join(import.meta.dirname, "..", ".env.stripe");
const { worker, url } = environments.production;

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!existsSync(FILE)) stop("There is no .env.stripe yet. Make it in this step's folder with one line: STRIPE_SETUP_KEY=sk_test_...");
const text = readFileSync(FILE, "utf8");
const saved = parseEnv(text);
const key = saved.STRIPE_SETUP_KEY ?? "";
if (!/^(sk|rk)_test_\w+$/.test(key)) stop("STRIPE_SETUP_KEY in .env.stripe is not a test key. It must start with sk_test_. Nothing was sent.");
if (url.includes("TODO")) stop("The server's address isn't in environments.ts yet. Nothing was sent.");

interface Thing { id: string; livemode?: boolean; url?: string; status?: string; secret?: string; product?: string; unit_amount?: number; metadata?: Record<string, string>; active?: boolean }

async function stripe(method: "GET" | "POST", path: string, params: Record<string, string> = {}): Promise<Thing & { data?: Thing[] }> {
  const query = new URLSearchParams(params);
  const response = await fetch(`https://api.stripe.com/v1${path}${method === "GET" ? `?${query}` : ""}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Stripe-Version": STRIPE_VERSION },
    ...(method === "POST" && { body: query }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => stop("Stripe didn't answer. Run it again: what was made is found, not made twice."));
  const body = (await response.json()) as Thing & { data?: Thing[]; error?: { type?: string; code?: string; param?: string } };
  // The code only: Stripe's own text can hold a part of the key.
  if (!response.ok) stop(`Stripe refused ${method} ${path}: ${body.error?.code ?? body.error?.type ?? response.status}${body.error?.param ? ` (${body.error.param})` : ""}`);
  if (body.livemode) stop("This is real money, not test mode. Stopped.");
  return body;
}

const OURS = { "metadata[made_by]": worker };
const isOurs = (thing: Thing) => thing.metadata?.made_by === worker;

async function price(plan: PaidPlan): Promise<{ id: string; product: string }> {
  const { name, dollarsPerMonth, callsPerMonth } = PLANS[plan];
  const lookup = `${worker}-${plan}`;
  const cents = dollarsPerMonth * 100;
  const [found] = (await stripe("GET", "/prices", { "lookup_keys[0]": lookup, active: "true" })).data!;
  if (found) {
    if (found.unit_amount !== cents) stop(`The ${name} price in Stripe isn't $${dollarsPerMonth}, as src/billing/plans.ts says. Which is right?`);
    return { id: found.id, product: found.product! };
  }
  const made = await stripe("POST", "/prices", {
    currency: "usd",
    unit_amount: String(cents),
    "recurring[interval]": "month",
    lookup_key: lookup,
    "product_data[name]": `Stockroom ${name} (${callsPerMonth.toLocaleString("en-US")} calls a month)`,
    ...OURS,
  });
  return { id: made.id, product: made.product! };
}

async function portal(prices: { id: string; product: string }[]): Promise<string> {
  const found = (await stripe("GET", "/billing_portal/configurations", { active: "true", limit: "100" })).data!.find(isOurs);
  if (found) return found.id;
  const made = await stripe("POST", "/billing_portal/configurations", {
    "features[invoice_history][enabled]": "true",
    "features[payment_method_update][enabled]": "true",
    "features[subscription_cancel][enabled]": "true",
    "features[subscription_cancel][mode]": "at_period_end", // the customer keeps what is paid for
    "features[subscription_update][enabled]": "true",
    "features[subscription_update][default_allowed_updates][0]": "price",
    "features[subscription_update][proration_behavior]": "always_invoice", // the difference is paid at once
    ...Object.fromEntries(prices.flatMap(({ id, product }, i) => [
      [`features[subscription_update][products][${i}][product]`, product],
      [`features[subscription_update][products][${i}][prices][0]`, id],
    ])),
    ...OURS,
  });
  return made.id;
}

async function webhook(): Promise<string> {
  const address = `${url}${WEBHOOK_PATH}`;
  const found = (await stripe("GET", "/webhook_endpoints", { limit: "100" })).data!.find((w) => w.url === address);
  if (found) return saved.STRIPE_WEBHOOK_SECRET ? "was there already; its secret is in .env.stripe" : "was there already, but its secret isn't in .env.stripe. Copy it from Stripe: Webhooks, this address, Signing secret";
  const made = await stripe("POST", "/webhook_endpoints", {
    url: address,
    api_version: STRIPE_VERSION,
    ...Object.fromEntries(WEBHOOK_EVENTS.map((event, i) => [`enabled_events[${i}]`, event])),
    ...OURS,
  });
  // Stripe tells it only this once. Into the file, not onto the screen.
  const others = text.split(/\r?\n/).filter((line) => line.trim() && !line.startsWith("STRIPE_WEBHOOK_SECRET="));
  writeFileSync(FILE, [...others, `STRIPE_WEBHOOK_SECRET=${made.secret}`, ""].join("\n"), { mode: 0o600 });
  return "made; its secret is in .env.stripe";
}

const [pro, team] = [await price("pro"), await price("team")];
const page = await portal([pro, team]);
console.log(`In environments.ts:\n    stripe: { pricePro: "${pro.id}", priceTeam: "${team.id}", portal: "${page}" },`);
console.log(`Webhook ${url}${WEBHOOK_PATH}: ${await webhook()}`);
