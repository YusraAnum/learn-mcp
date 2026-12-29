// Can the billing be tricked? Each block is one way somebody might try, or one
// way that Stripe's messages can arrive in a mess. Stripe itself is a stand-in.
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedCompany } from "../../scripts/seed-my-company";
import { monthOf, nextMonth } from "../../src/billing/plans";
import { findStripeCompany, forBilling, forTenant } from "../../src/db";
import { companyUsage } from "../../src/state";
import type { CompanyUsage } from "../../src/state/company-usage";
import { callOnce, callTool, ownerClient, shared } from "../helpers/companies";
import { csvOf, deliver, heldImport } from "../helpers/imports";
import { BASE, modernRpc, rpc, signUpAndConnect, type SignedIn } from "../helpers/mcp-client";
import { eventOf, FakeStripe, now, send, signature, withPlan, type StripeEvent, type Sub } from "../helpers/stripe";

const testEnv = env as unknown as { AUTH_DB: D1Database; HYPERDRIVE: Hyperdrive; PLAN_LINKS: string; STRIPE_SECRET_KEY: string };
const LINKS = { elicitation: { url: {} } };
const FORMS = { elicitation: { form: {} } };

let stripe: FakeStripe;
beforeEach(() => void (stripe = new FakeStripe().start()));
afterEach(() => void vi.restoreAllMocks());

const newCompany = () => signUpAndConnect(undefined, { plan: "free" });
const plan = async (user: SignedIn) => (await callOnce(user, "get_my_plan")).structuredContent;
const setRole = (user: SignedIn, role: string) => testEnv.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ?').bind(role, user.userId).run();
const setUsed = (user: SignedIn, used: number) => runInDurableObject(companyUsage(user), (_: CompanyUsage, state) => state.storage.kv.put("count", { month: monthOf(), used }));
const used = (user: SignedIn) => companyUsage(user).used(monthOf());
const events = (user: SignedIn) => forBilling(user.orgId, (db) => db.query<{ id: string; outcome: string }>("SELECT event_id AS id, outcome FROM stripe_events ORDER BY received_at"));
/** Opens a payment page as an admin and returns its session ID. */
async function openCheckout(user: SignedIn, to: "pro" | "team" = "pro"): Promise<string> {
  const { structuredContent } = await callOnce(user, "change_plan", { plan: to });
  return structuredContent.url.split("/").pop();
}
async function buy(user: SignedIn, to: "pro" | "team" = "pro"): Promise<{ sub: Sub; event: StripeEvent }> {
  const paid = stripe.pay(await openCheckout(user, to));
  expect(await send(paid.event)).toEqual({ status: 200, outcome: "applied" });
  return paid;
}
const change = (sub: Sub, created = now()) => eventOf("customer.subscription.updated", sub, created);
const cancelled = (sub: Sub, created = now()) => eventOf("customer.subscription.deleted", { ...sub, status: "canceled" }, created);

describe("who may change the plan", () => {
  it("refuses a member who isn't an admin, and asks Stripe for nothing", async () => {
    const user = await newCompany();
    await setRole(user, "member");
    const answer = await callOnce(user, "change_plan", { plan: "pro" });
    expect(answer.isError).toBe(true);
    expect(answer.content[0].text).toMatch(/^403 Forbidden: change_plan needs the admin role/);
    expect((await modernRpc(user.token, "tools/call", { name: "change_plan", arguments: { plan: "pro" } }, LINKS)).result.content[0].text).toMatch(/^403/);
    expect(stripe.requests).toEqual([]);
    expect((await plan(user)).canChange).toBe(false);
  });

  it("gives an admin Stripe's own page, says that nothing has changed, and changes nothing", async () => {
    const user = await newCompany();
    const { structuredContent, content } = await callOnce(user, "change_plan", { plan: "pro" });
    expect(structuredContent).toEqual({ requested: "pro", planNow: "free", url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//) });
    expect(content[0].text).toMatch(/still on the Free plan.*only when Stripe confirms/s);
    // What Stripe is told: a price, and nothing about who the user or the company is.
    const [{ params, headers }] = stripe.requests;
    expect(params).toMatchObject({ mode: "subscription", "line_items[0][price]": "price_local_pro", "allowed_payment_method_types[0]": "card" });
    expect(JSON.stringify(params)).not.toMatch(new RegExp(`${user.orgId}|${user.userId}|${user.email}|metadata`));
    expect(headers.get("Idempotency-Key")).toBeTruthy();
    // Coming back from the page changes nothing either.
    expect((await SELF.fetch(`${BASE}/billing/done?session_id=${structuredContent.url.split("/").pop()}`)).status).toBe(200);
    expect((await plan(user)).plan).toBe("free");
  });
});

describe("a message changes only the company whose payment page it was", () => {
  it("ignores metadata and a reference that name another company", async () => {
    const [alice, bob] = [await newCompany(), await newCompany()];
    const { event } = stripe.pay(await openCheckout(alice, "team"), { metadata: { orgId: bob.orgId, org_id: bob.orgId, company: bob.orgId }, client_reference_id: bob.orgId });
    expect(await send(event)).toEqual({ status: 200, outcome: "applied" });
    expect(await plan(alice)).toMatchObject({ plan: "team", limit: 10_000 });
    expect(await plan(bob)).toMatchObject({ plan: "free", limit: 100 });
    expect(await events(bob)).toEqual([]);
  });

  it("does nothing for a payment page that isn't ours, and asks to wait for a subscription it doesn't know yet", async () => {
    const sub = stripe.subscribe("team");
    expect(await send(eventOf("checkout.session.completed", { id: "cs_test_someone_elses", mode: "subscription", payment_status: "paid", subscription: sub.id }))).toEqual({ status: 200, outcome: "unknown" });
    expect((await send(change(sub))).status).toBe(409);
  });

  it("lets nobody read whose IDs there are: one exact ID gives one company, and the table itself is closed", async () => {
    const [alice, bob] = [await newCompany(), await newCompany()];
    const session = await openCheckout(alice);
    expect(await findStripeCompany(session)).toBe(alice.orgId);
    for (const guess of ["", "%", "cs_test_%", session.slice(0, -1), alice.orgId]) expect(await findStripeCompany(guess), guess).toBeNull();
    const asBob = (sql: string, params: unknown[] = []) => forTenant(shared(bob.orgId), (db) => db.query(sql, params), { write: true });
    await expect(asBob("SELECT * FROM stripe_routes")).rejects.toMatchObject({ code: "42501" });
    await expect(asBob("UPDATE stripe_routes SET org_id = $1", [bob.orgId])).rejects.toMatchObject({ code: "42501" });
    await expect(asBob("INSERT INTO stripe_routes (stripe_id, org_id) VALUES ('sub_planted1', $1)", [alice.orgId])).rejects.toMatchObject({ code: "42501" });
    // Taking over Alice's ID for his own company fails too: it is there already.
    await expect(asBob("INSERT INTO stripe_routes (stripe_id, org_id) VALUES ($1, $2)", [session, bob.orgId])).rejects.toMatchObject({ code: "23505" });
    expect(await asBob("SELECT * FROM checkout_sessions")).toEqual([]);
  });
});

describe("a message that Stripe didn't sign is not read", () => {
  it("refuses no signature, a wrong secret, a changed body and an old one", async () => {
    const user = await newCompany();
    const { event } = stripe.pay(await openCheckout(user));
    const body = JSON.stringify(event);
    const bad: [string, string | null][] = [
      [body, null],
      [body, "t=1,v1=00"],
      [body, `t=${now()},v1=${"0".repeat(64)}`],
      [body, await signature(body, "whsec_another_secret")],
      [body.replace("sub_", "sub_x"), await signature(body)],
      [body, await signature(body, undefined, now() - 301)],
      [body, (await signature(body)).replace("v1=", "v0=")],
    ];
    for (const [text, header] of bad) expect((await send(text, header)).status, String(header)).toBe(400);
    expect((await plan(user)).plan).toBe("free");
    expect((await SELF.fetch(`${BASE}/billing/stripe`)).status).toBe(405);
    expect((await send(event)).outcome).toBe("applied"); // the same message, really signed
  });

  it("ignores real money, a page nobody paid on, and other kinds of message", async () => {
    const user = await newCompany();
    const { event } = stripe.pay(await openCheckout(user));
    expect((await send({ ...event, livemode: true })).outcome).toBe("ignored");
    expect((await send({ ...event, data: { object: { ...(event.data.object as object), payment_status: "unpaid" } } })).outcome).toBe("ignored");
    expect((await send(eventOf("invoice.paid", {}))).outcome).toBe("ignored");
    expect((await plan(user)).plan).toBe("free");
  });
});

describe("messages that come twice, late or in the wrong order", () => {
  it("applies the same message once, also when both copies arrive together", async () => {
    const user = await newCompany();
    const { event } = stripe.pay(await openCheckout(user));
    const both = await Promise.all([send(event), send(event), send(event)]);
    expect(both.map((r) => r.outcome).sort()).toEqual(["applied", "duplicate", "duplicate"]);
    expect((await send(event)).outcome).toBe("duplicate");
    expect(await events(user)).toEqual([{ id: event.id, outcome: "applied" }]);
    expect((await plan(user)).plan).toBe("pro");
  });

  it("a second copy of the payment doesn't undo what came in between", async () => {
    const user = await newCompany();
    const { sub, event } = await buy(user, "team");
    expect((await send(cancelled(sub, now() + 1))).outcome).toBe("applied");
    expect((await send(event)).outcome).toBe("duplicate");
    expect((await plan(user)).plan).toBe("free");
  });

  it("an older message after a newer one changes nothing", async () => {
    const user = await newCompany();
    const { sub } = await buy(user, "pro");
    const later = now() + 100;
    expect((await send(change(withPlan(sub, "team"), later))).outcome).toBe("applied");
    expect((await send(change(sub, later - 50))).outcome).toBe("older"); // still says Pro
    expect((await send(cancelled(sub, later - 10))).outcome).toBe("older");
    expect((await plan(user)).plan).toBe("team");
    expect((await events(user)).map((e) => e.outcome)).toEqual(["applied", "applied", "older", "older"]);
  });

  it("a late message about an old subscription doesn't touch the new one", async () => {
    const user = await newCompany();
    const first = await buy(user, "pro");
    await send(cancelled(first.sub));
    const second = await buy(user, "team");
    expect((await send(cancelled(first.sub, now() + 60))).outcome).toBe("other_subscription");
    expect((await plan(user)).plan).toBe("team");
    expect(second.sub.id).not.toBe(first.sub.id);
  });

  it("tries again later if Stripe can't be asked what was bought", async () => {
    const user = await newCompany();
    const { event } = stripe.pay(await openCheckout(user));
    stripe.down = true;
    expect((await send(event)).status).toBe(500);
    expect((await plan(user)).plan).toBe("free");
    stripe.down = false;
    expect((await send(event)).outcome).toBe("applied");
  });

  it("follows a failed card, a cancellation that is still to come, and the end", async () => {
    const user = await newCompany();
    const { sub } = await buy(user);
    await send(change({ ...sub, status: "past_due" }));
    expect(await plan(user)).toMatchObject({ plan: "pro", status: "past_due" });
    await send(change({ ...sub, status: "unpaid" }));
    expect(await plan(user)).toMatchObject({ plan: "free", status: "unpaid" });
    await send(change({ ...sub, cancel_at_period_end: true }));
    const ending = await plan(user);
    expect(ending).toMatchObject({ plan: "pro", renewsOn: null, endsOn: expect.stringMatching(/^\d{4}-/) });
    await send(cancelled(sub));
    expect(await plan(user)).toMatchObject({ plan: "free", status: "ended", endsOn: null });
  });
});

describe("the company can't pay twice", () => {
  it("closes the first payment page when a second one is opened", async () => {
    const user = await newCompany();
    const first = await openCheckout(user, "pro");
    const second = await openCheckout(user, "team");
    expect([first, second].map((id) => stripe.sessions.get(id)!.status)).toEqual(["expired", "open"]);
  });

  it("opens none while Stripe's confirmation is on its way", async () => {
    const user = await newCompany();
    stripe.pay(await openCheckout(user));
    expect((await callOnce(user, "change_plan", { plan: "pro" })).content[0].text).toMatch(/has just paid.*Don't pay again/);
    expect(stripe.sessions.size).toBe(1);
  });

  it("sends a company that pays already to its own subscription, never to a second one", async () => {
    const user = await newCompany();
    const { sub } = await buy(user, "pro");
    expect((await callOnce(user, "change_plan", { plan: "pro" })).content[0].text).toMatch(/on the Pro plan already/);
    stripe.requests = [];
    expect((await callOnce(user, "change_plan", { plan: "team" })).structuredContent.url).toMatch(/^https:\/\/billing\.stripe\.com\//);
    expect(stripe.requests.map((r) => r.path)).toEqual([`/subscriptions/${sub.id}`, "/billing_portal/sessions"]);
    expect(stripe.requests[1].params).toMatchObject({ customer: sub.customer, "flow_data[type]": "subscription_update_confirm", "flow_data[subscription_update_confirm][items][0][price]": "price_local_team" });
    await callOnce(user, "change_plan", { plan: "free" });
    expect(stripe.requests.at(-1)!.params).toMatchObject({ "flow_data[type]": "subscription_cancel", "flow_data[subscription_cancel][subscription]": sub.id });
    expect((await plan(user)).plan).toBe("pro");
  });

  it("has nothing to cancel on Free, never uses a live key, and is clear when Stripe is down", async () => {
    const user = await newCompany();
    expect((await callOnce(user, "change_plan", { plan: "free" })).content[0].text).toMatch(/nothing to cancel/);
    stripe.down = true;
    expect((await callOnce(user, "change_plan", { plan: "pro" })).content[0].text).toMatch(/Nothing was changed and nothing was paid/);
    stripe.down = false;
    const key = testEnv.STRIPE_SECRET_KEY;
    testEnv.STRIPE_SECRET_KEY = key.replace("test", "live");
    try {
      expect((await callOnce(user, "change_plan", { plan: "pro" })).isError).toBe(true);
      expect(stripe.requests).toEqual([]);
    } finally {
      testEnv.STRIPE_SECRET_KEY = key;
    }
  });
});

describe("an app that can open a page is asked to (URL mode)", () => {
  const call = (user: SignedIn, extra: object = {}, args = { plan: "pro" }) => modernRpc(user.token, "tools/call", { name: "change_plan", arguments: args, ...extra }, LINKS);

  it("asks with Stripe's address and no form, and makes no second page when the user is back", async () => {
    const user = await newCompany();
    const { result } = await call(user);
    expect(result.resultType).toBe("input_required");
    expect(result.inputRequests.open).toMatchObject({ method: "elicitation/create", params: { mode: "url", url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//), message: expect.stringMatching(/Pro plan, \$29 a month/) } });
    expect(JSON.stringify(result)).not.toMatch(/requestedSchema|card/i);

    const back = { requestState: result.requestState, inputResponses: { open: { action: "accept" } } };
    const answer = (await call(user, back)).result;
    expect(answer.structuredContent).toEqual({ requested: "pro", planNow: "free", url: null });
    expect(answer.content[0].text).toMatch(/still on the Free plan/); // opening it isn't paying
    expect(stripe.sessions.size).toBe(1);
    expect((await call(user, back)).result.content[0].text).toMatch(/already used/);
  });

  it("does nothing on a no, and refuses somebody else's yes or one for another plan", async () => {
    const [user, other] = [await newCompany(), await newCompany()];
    const { requestState } = (await call(user)).result;
    const yes = { requestState, inputResponses: { open: { action: "accept" } } };
    expect((await call(other, yes)).result.content[0].text).toMatch(/can't be used/);
    expect((await call(user, yes, { plan: "team" })).result.content[0].text).toMatch(/can't be used/);
    expect((await call(user, { requestState, inputResponses: { open: { action: "decline" } } })).result.content[0].text).toMatch(/did not open the page/);
    expect((await plan(user)).plan).toBe("free");
  });
});

describe("the limit", () => {
  it("twenty calls at once can't go past it", async () => {
    const user = await newCompany();
    await setUsed(user, 93);
    const answers = await Promise.all(Array.from({ length: 20 }, () => callOnce(user, "whoami")));
    expect(answers.filter((a) => !a.isError)).toHaveLength(7);
    expect(await used(user)).toBe(100);
  });

  it("says what happened, what still works and where the plans are, and gives no data", async () => {
    const user = await newCompany();
    await setUsed(user, 100);
    const answer = await callOnce(user, "list_orders");
    expect(answer.isError).toBe(true);
    expect(answer.structuredContent).toBeUndefined();
    expect(answer.content[0].text).toContain(`used all 100 calls in its Free plan this month`);
    expect(answer.content[0].text).toContain(nextMonth());
    expect(answer.content[0].text).toContain(`${BASE}/plans`);
    expect(await plan(user)).toMatchObject({ used: 100, left: 0 });
    await buy(user, "pro"); // upgrading works with nothing left ...
    expect((await callOnce(user, "whoami")).isError).toBeUndefined(); // ... and counts from the next call
    expect(await plan(user)).toMatchObject({ plan: "pro", used: 101, left: 1_899 });
  });

  it("is for one company: its people share it, and another company's calls never count", async () => {
    const [alice, bob] = [await newCompany(), await newCompany()];
    await setUsed(alice, 100);
    expect((await callOnce(bob, "whoami")).isError).toBeUndefined();
    expect([await used(alice), await used(bob)]).toEqual([100, 1]);
    expect(await used({ ...bob, orgId: alice.orgId })).toBe(100); // whoever asks: the object is the company's
  });

  it("counts only calls that did something", async () => {
    const user = await newCompany();
    await setRole(user, "member");
    for (const [name, args] of [["list_company_members", {}], ["list_orders", { cursor: "nonsense" }], ["get_my_plan", {}]] as const) await callOnce(user, name, args);
    expect(await used(user)).toBe(0);
    await setRole(user, "admin");
    expect((await callOnce(user, "update_company_settings", { currency: "EUR" })).structuredContent.confirmation).toBeTruthy();
    expect(await used(user)).toBe(0); // it only asked
    await callTool(user, "update_company_settings", { currency: "EUR" });
    expect(await used(user)).toBe(1);
  });

  it("starts at 0 in a new month, and an old call can't lower the new count", async () => {
    const usage = companyUsage(await newCompany());
    expect(await usage.spend("2026-11", 100, 100)).toEqual({ allowed: true, used: 100 });
    expect(await usage.spend("2026-12", 1, 100)).toEqual({ allowed: true, used: 1 });
    await usage.giveBack("2026-11", 50);
    expect(await usage.used("2026-12")).toBe(1);
  });
});

describe("a server listed where plans may not be shown", () => {
  it("keeps the limit, and drops the tool, the prices and every link", async () => {
    const user = await newCompany();
    await setUsed(user, 100);
    testEnv.PLAN_LINKS = "off";
    try {
      const { tools } = await rpc(user.token, "tools/list");
      expect(tools.map((t: { name: string }) => t.name)).toContain("get_my_plan");
      expect(tools.map((t: { name: string }) => t.name)).not.toContain("change_plan");
      const refused = await callOnce(user, "whoami");
      const mine = await callOnce(user, "get_my_plan");
      expect(refused.isError).toBe(true);
      expect(mine.structuredContent).toMatchObject({ used: 100, left: 0, plans: [], plansUrl: null, canChange: false });
      for (const answer of [refused, mine]) expect(JSON.stringify(answer)).not.toMatch(/https?:|\$|upgrade|change_plan|stripe/i);
    } finally {
      testEnv.PLAN_LINKS = "on";
    }
  });
});

describe("a big report", () => {
  let alice: SignedIn;
  beforeAll(async () => {
    alice = await newCompany();
    const owner = await ownerClient();
    try {
      await seedCompany(owner, alice.orgId);
    } finally {
      await owner.end();
    }
  });

  it("asks first with what it costs, costs 25 once, and is free to ask for again", async () => {
    await setUsed(alice, 10);
    const { result } = await modernRpc(alice.token, "tools/call", { name: "start_sales_report", arguments: { year: 2026 } }, FORMS);
    expect(result.inputRequests.confirm.params.message).toMatch(/counts as 25 of the 100 calls/);
    expect(await used(alice)).toBe(10);
    const started = await callTool(alice, "start_sales_report", { year: 2026 });
    expect(started.structuredContent.alreadyStarted).toBe(false);
    expect(await used(alice)).toBe(35);
    const again = await callOnce(alice, "start_sales_report", { year: 2026 }); // no question: nothing new is built
    expect(again.structuredContent).toMatchObject({ runId: started.structuredContent.runId, alreadyStarted: true });
    expect(await used(alice)).toBe(36);
  });

  it("counts a short one like any call, and eleven months are short", async () => {
    await setUsed(alice, 0);
    expect((await callOnce(alice, "generate_sales_report", { from: "2026-01-01", to: "2026-11-30" })).isError).toBeUndefined();
    expect(await used(alice)).toBe(1);
    expect((await callOnce(alice, "generate_sales_report", { from: "2025-02-01", to: "2026-01-31" })).structuredContent.confirmation.question).toMatch(/25 of the 100/);
  });

  it("refuses one that doesn't fit before asking, and says how many calls are left", async () => {
    await setUsed(alice, 80);
    expect((await callOnce(alice, "start_sales_report", { year: 2025 })).content[0].text).toMatch(/needs 25 calls.*has 20 of the 100/);
    expect(await used(alice)).toBe(80);
  });
});

describe("a cancellation stops work that is still waiting", () => {
  it("an import: the messages still in the queue save nothing", async () => {
    const user = await newCompany();
    const owner = await ownerClient();
    try {
      await seedCompany(owner, user.orgId);
    } finally {
      await owner.end();
    }
    const { sub } = await buy(user, "pro");
    const [{ customerEmail }] = (await callOnce(user, "list_orders", { limit: 1 })).structuredContent.orders;
    const rows = Array.from({ length: 60 }, (_, i) => `2025-03-01,${customerEmail},Espresso Blend 1kg,1,${10 + i}.00`);
    const { importId, messages } = await heldImport(shared(user.orgId), user, csvOf(rows), "pro");
    expect(messages).toHaveLength(2);
    await deliver([messages[0]]);
    await send(cancelled(sub));
    expect(await deliver([messages[1]])).toEqual([{ done: "ack" }]);
    const status = (await callOnce(user, "get_import_status", { importId })).structuredContent;
    expect(status).toMatchObject({ state: "refused", rowsDone: 50, refusedReason: expect.stringMatching(/smaller plan now/) });
  });

  it("a report: it ends at its next step and is never published, and an upgrade stops nothing", async () => {
    const user = await newCompany();
    const { sub } = await buy(user, "pro");
    await send(change(withPlan(sub, "team")));
    const { runId } = (await callTool(user, "start_sales_report", { year: 2024 })).structuredContent;
    const state = async () => (await callOnce(user, "get_report_status", { runId })).structuredContent;
    await vi.waitUntil(async () => (await state()).state === "waiting_for_approval", { timeout: 25_000, interval: 300 });
    await send(change(sub, now() + 1)); // down to Pro while it waits
    await callTool(user, "approve_report", { runId });
    await vi.waitUntil(async () => (await state()).finished, { timeout: 25_000, interval: 300 });
    expect(await state()).toMatchObject({ state: "refused", error: expect.stringMatching(/smaller plan now.*not published/) });

    const other = (await callTool(user, "start_sales_report", { year: 2023 })).structuredContent.runId;
    const isAt = (id: string, wanted: string) => vi.waitUntil(async () => (await callOnce(user, "get_report_status", { runId: id })).structuredContent.state === wanted, { timeout: 25_000, interval: 300 });
    await isAt(other, "waiting_for_approval");
    await send(change(withPlan(sub, "team"), now() + 2));
    await callTool(user, "approve_report", { runId: other });
    await isAt(other, "published");
  });
});

describe("the pages", () => {
  it("show the plans to anybody, hold nothing about a company and can't be framed", async () => {
    const res = await SELF.fetch(`${BASE}/plans`);
    const html = await res.text();
    expect(html).toMatch(/Pro<\/td><td>\$29<\/td><td>2,000/);
    expect(html).not.toContain("<script");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect((await SELF.fetch(`${BASE}/billing/cancelled`)).status).toBe(200);
  });
});
