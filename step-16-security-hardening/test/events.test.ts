// Events: what is recorded and when, how it gets out, and what a client sees.
// One company against another is at the end.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { z } from "zod";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedCompany } from "../scripts/seed-my-company";
import { forTenant } from "../src/db";
import { DEFINITIONS } from "../src/events/definitions";
import { publishPending, recordThresholds } from "../src/events/outbox";
import { callbackUrlProblem, isPublicAddress, sign } from "../src/events/webhook";
import { userState } from "../src/state";
import { MAX_SUBSCRIPTIONS, REMINDER_MS, type Subscription } from "../src/state/user-state";
import { saveRows } from "../src/imports/store";
import { createOrder } from "../src/tools/create-order";
import { heldImport, csvOf } from "./helpers/imports";
import { callTool, ownerClient, shared } from "./helpers/companies";
import { asOwner, deliver, HOOK, Outside, SECRET, secretOf, subscribe } from "./helpers/events";
import eventsSchema from "./fixtures/events-schema.json";
import { modernRpc, postMcp, rpc, MODERN_REQUEST, signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

const BEANS = "Arabica Coffee Beans 1kg";
const testEnv = env as unknown as { AUTH_DB: D1Database; SALES_EVENTS: Queue };
const today = new Date().toISOString().slice(0, 10);
const month = today.slice(0, 7);

let alice: SignedIn;
let bob: SignedIn;
let customer: { name: string; email: string };
let price: number;
let outside: Outside;

const seed = async (user: SignedIn) => {
  const owner = await ownerClient();
  try {
    await seedCompany(owner, user.orgId);
  } finally {
    await owner.end();
  }
};

beforeAll(async () => {
  [alice, bob] = await Promise.all([signUpAndConnect(), signUpAndConnect()]);
  await seed(alice);
  await seed(bob);
  [customer] = await asOwner(alice.orgId, "SELECT name, email FROM customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1", [alice.orgId]);
  [{ price }] = await asOwner<{ price: number }>(alice.orgId, "SELECT list_price::float8 AS price FROM products WHERE org_id = $1 AND name = $2", [alice.orgId, BEANS]);
});

const forgetWrites = (user: SignedIn) => runInDurableObject(userState(user), (_, ctx) => void ctx.storage.kv.delete("writes"));
beforeEach(async () => {
  outside = new Outside();
  for (const user of [alice, bob]) {
    await forgetWrites(user);
    await userState(user).removeAllSubscriptions();
  }
});
afterEach(async () => {
  // Work that goes on after an answer must be over before the pretend internet goes away.
  await vi.waitUntil(async () => (await unpublished(alice)) + (await unpublished(bob)) === 0, { timeout: 10_000, interval: 100 }).catch(() => {});
  vi.restoreAllMocks();
});

const unpublished = async (user: SignedIn) => (await asOwner<{ n: number }>(user.orgId, "SELECT count(*)::int AS n FROM events WHERE org_id = $1 AND published_at IS NULL", [user.orgId]))[0].n;
const eventsOf = (user: SignedIn) => asOwner<{ position: number; event_id: string; name: string; data: any }>(user.orgId, "SELECT position::int, event_id, name, data FROM events WHERE org_id = $1 ORDER BY position", [user.orgId]);
const order = (user: SignedIn, quantity = 1, orderDate?: string) => callTool(user, "create_order", { customerEmail: customer.email, lines: [{ product: BEANS, quantity }], ...(orderDate && { orderDate }) });
/** Saves an order and waits until its event is on the (held) queue. */
async function sentOrder(user: SignedIn, quantity = 1) {
  const result = await order(user, quantity);
  expect(result.isError).toBeFalsy();
  await vi.waitUntil(async () => (await unpublished(user)) === 0, { timeout: 10_000, interval: 50 });
  return result.structuredContent as { orderNumber: string; total: number };
}
const stored = async (user: SignedIn, id: string) => (await userState(user).getSubscription(id)) as Subscription | null;
const setTarget = (user: SignedIn, target: number | null) =>
  asOwner(user.orgId, "INSERT INTO company_playbooks (org_id, monthly_sales_target) VALUES ($1, $2) ON CONFLICT (org_id) DO UPDATE SET monthly_sales_target = $2", [user.orgId, target]);
const monthTotal = async (user: SignedIn, of = month) =>
  (await asOwner<{ total: number }>(user.orgId, "SELECT coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS total FROM orders o JOIN order_items i USING (org_id, order_id) WHERE org_id = $1 AND to_char(order_date, 'YYYY-MM') = $2", [user.orgId, of]))[0].total;

describe("recording", () => {
  it("order.created is saved with its order: ID, total and customer name, and nothing else", async () => {
    const { orderNumber, total } = await sentOrder(alice, 2);
    const last = (await eventsOf(alice)).at(-1)!;
    expect(last).toMatchObject({ name: "order.created", data: { orderId: orderNumber, total, customer: customer.name } });
    expect(Object.keys(last.data).sort()).toEqual(["customer", "orderId", "total"]);
    expect(JSON.stringify(last)).not.toContain("@");
  });

  it("an order that is refused or rolled back leaves no event", async () => {
    const before = await eventsOf(alice);
    expect((await callTool(alice, "create_order", { customerEmail: customer.email, lines: [{ product: "No such thing", quantity: 1 }] })).isError).toBe(true);
    await expect(
      forTenant(
        shared(alice.orgId),
        async (db) => {
          await createOrder(db, { ...alice, requestId: crypto.randomUUID() }, { customerEmail: customer.email, lines: [{ product: BEANS, quantity: 1 }] });
          throw new Error("something later failed");
        },
        { write: true },
      ),
    ).rejects.toThrow("something later failed");
    expect(await eventsOf(alice)).toEqual(before);
  });

  it("submitting a draft sends one event, and submitting it twice sends no second one", async () => {
    await callTool(alice, "add_to_draft", { customerEmail: customer.email, lines: [{ product: BEANS, quantity: 1 }] });
    const before = (await eventsOf(alice)).length;
    const answers = await Promise.all([callTool(alice, "submit_draft"), callTool(alice, "submit_draft")]);
    expect(answers.some((a) => !a.isError)).toBe(true);
    expect((await eventsOf(alice)).length).toBe(before + 1);
  });

  it("numbers 8 orders saved at once without a gap or a double", async () => {
    const before = (await eventsOf(alice)).length;
    const answers = await Promise.all(Array.from({ length: 8 }, () => order(alice)));
    expect(answers.every((a) => !a.isError)).toBe(true);
    expect((await eventsOf(alice)).map((e) => e.position)).toEqual(Array.from({ length: before + 8 }, (_, i) => i + 1));
  });
});

describe("sales.threshold_reached", () => {
  const reached = async (user: SignedIn) => (await eventsOf(user)).filter((e) => e.name === "sales.threshold_reached");

  it("is recorded once, by the order that passes the target, even when several arrive at once", async () => {
    const user = await signUpAndConnect();
    await seed(user);
    const start = await monthTotal(user);
    expect(await reached(user)).toEqual([]);
    await setTarget(user, Math.round((start + price * 2.5) * 100) / 100); // the third order passes it
    expect((await Promise.all(Array.from({ length: 5 }, () => order(user)))).every((a) => !a.isError)).toBe(true);
    const events = await reached(user);
    expect(events).toHaveLength(1);
    expect(events[0].data).toEqual({ month, total: Math.round((start + price * 3) * 100) / 100, threshold: Math.round((start + price * 2.5) * 100) / 100 });

    // A higher target can be passed again.
    await setTarget(user, Math.round((start + price * 5.5) * 100) / 100);
    await order(user);
    expect(await reached(user)).toHaveLength(2);
    // A lower one was passed long ago.
    await setTarget(user, 1);
    await order(user);
    expect(await reached(user)).toHaveLength(2);
    await setTarget(user, null);
    await order(user);
    expect(await reached(user)).toHaveLength(2);
  }, 60_000); // 8 orders, each asked and confirmed

  it("is not missed when two imports each bring half of what was needed, at the same moment", async () => {
    const user = await signUpAndConnect();
    await seed(user);
    await setTarget(user, (await monthTotal(user)) + 150);
    let saved = 0;
    const half = (n: number) =>
      forTenant(
        shared(user.orgId),
        async (db) => {
          const [{ id }] = await db.query<{ id: number }>("INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT $1, $2, min(customer_id), $3 FROM customers WHERE org_id = $1 RETURNING order_id::int AS id", [user.orgId, `HALF-${n}`, today]);
          await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, $2, min(product_id), 1, 100 FROM products WHERE org_id = $1", [user.orgId, id]);
          saved += 1;
          await vi.waitUntil(() => saved === 2, { timeout: 5_000, interval: 10 }); // both are saved, neither is committed
          await recordThresholds(db, { ...user, requestId: crypto.randomUUID() }, [{ orderDate: today, amount: 100 }]);
          await new Promise((done) => setTimeout(done, 400));
        },
        { write: true },
      );
    await Promise.all([half(1), half(2)]);
    expect(await reached(user)).toHaveLength(1);
  });

  it("reaching the target exactly counts, one cent less doesn't", async () => {
    const user = await signUpAndConnect();
    await seed(user);
    const start = await monthTotal(user);
    await setTarget(user, Math.round((start + price) * 100 + 1) / 100);
    await order(user);
    expect(await reached(user)).toHaveLength(0);
    await setTarget(user, Math.round((start + price * 2) * 100) / 100);
    await order(user);
    expect(await reached(user)).toHaveLength(1);
  });

  it("watches this month and the last one, not an old one, whichever way the orders come", async () => {
    const user = await signUpAndConnect();
    await seed(user);
    const by = { ...user, requestId: crypto.randomUUID() };
    await setTarget(user, 0.01);
    // Three months in a row that have sales, with the last one as "this month".
    const [{ last }] = await asOwner<{ last: string }>(
      user.orgId,
      `WITH months AS (SELECT DISTINCT date_trunc('month', order_date)::date AS m FROM orders WHERE org_id = $1)
       SELECT to_char(max(a.m), 'YYYY-MM') AS last FROM months a JOIN months b ON b.m = a.m - interval '1 month' JOIN months c ON c.m = a.m - interval '2 months'`,
      [user.orgId],
    );
    const [y, m] = last.split("-").map(Number);
    const monthBack = (n: number) => new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7);
    const sales = [0, 1, 2].map((n) => ({ orderDate: `${monthBack(n)}-05`, amount: 1e9 }));
    await forTenant(shared(user.orgId), (db) => recordThresholds(db, by, sales, new Date(`${last}-15T00:00:00Z`)), { write: true });
    expect((await reached(user)).map((e) => e.data.month)).toEqual([monthBack(0), monthBack(1)]);
  });

  it("an import can pass the target, but sends no order.created", async () => {
    const user = await signUpAndConnect();
    await seed(user);
    await setTarget(user, (await monthTotal(user)) + 500);
    const before = (await eventsOf(user)).length;
    const { importId, messages } = await heldImport(shared(user.orgId), user, csvOf([1, 2, 3].map(() => `${today},${customer.email},${BEANS},1,300.00`)));
    const rows = messages.flatMap((m) => m.rows);
    const save = () => forTenant(shared(user.orgId), (db) => saveRows(db, { ...user, requestId: crypto.randomUUID() }, importId, rows), { write: true });
    expect(await save()).toMatchObject({ saved: 3 });
    expect((await eventsOf(user)).slice(before).map((e) => e.name)).toEqual(["sales.threshold_reached"]);
    await save(); // the message again
    expect(await eventsOf(user)).toHaveLength(before + 1);
    await publishPending(shared(user.orgId));
  });
});

describe("getting out of the outbox", () => {
  it("a queue that is down doesn't fail the order, and the alarm sends the event later", async () => {
    const queue = vi.spyOn(testEnv.SALES_EVENTS, "sendBatch").mockRejectedValue(new Error("queue down"));
    const result = await order(alice);
    expect(result.isError).toBeFalsy();
    await vi.waitUntil(() => queue.mock.calls.length > 0, { timeout: 5_000 });
    expect(await unpublished(alice)).toBe(1);

    // A minute later, with the queue working again.
    vi.restoreAllMocks();
    outside = new Outside();
    const state = userState(alice);
    await runInDurableObject(state, (_, ctx) => {
      const reminders = [...ctx.storage.kv.list<{ tenant: unknown; dueAt: number }>({ prefix: "reminder:" })];
      expect(reminders).toHaveLength(1);
      expect(reminders[0][1].dueAt - Date.now()).toBeLessThanOrEqual(REMINDER_MS);
      ctx.storage.kv.put(reminders[0][0], { ...reminders[0][1], dueAt: Date.now() - 1 });
    });
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await unpublished(alice)).toBe(0);
    expect(outside.waiting).toMatchObject([{ kind: "event", tenant: { orgId: alice.orgId, userId: alice.userId } }]);
    expect(await runInDurableObject(state, (_, ctx) => [...ctx.storage.kv.list({ prefix: "reminder:" })])).toEqual([]);
  });

  it("the next order also takes along what was left behind", async () => {
    const queue = vi.spyOn(testEnv.SALES_EVENTS, "sendBatch").mockRejectedValue(new Error("queue down"));
    await order(alice);
    await vi.waitUntil(() => queue.mock.calls.length > 0, { timeout: 5_000 });
    vi.restoreAllMocks();
    outside = new Outside();
    await sentOrder(alice);
    expect(outside.waiting).toHaveLength(2);
  });

  it("calls the reminder off when all went well", async () => {
    const reminders = () => runInDurableObject(userState(bob), (_, ctx) => [...ctx.storage.kv.list({ prefix: "reminder:" })].length);
    await sentOrder(bob);
    await vi.waitUntil(async () => (await reminders()) === 0, { timeout: 5_000 });
    // A refused order leaves none either.
    await callTool(bob, "create_order", { customerEmail: customer.email, lines: [{ product: "No such thing", quantity: 1 }] });
    await vi.waitUntil(async () => (await reminders()) === 0, { timeout: 5_000 });
  });
});

describe("events/list and capabilities", () => {
  it("offers both events by poll and webhook, with the schemas we check against", async () => {
    const { result } = await modernRpc(alice.token, "events/list", {});
    expect(result.resultType).toBe("complete");
    expect(result.events.map((e: { name: string }) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const event of result.events) {
      expect(event.delivery).toEqual(["poll", "webhook"]);
      expect(event.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(Object.keys(event.payloadSchema.properties)).toHaveLength(3);
      expect(event.description).toBe(DEFINITIONS[event.name as "order.created"].description);
    }
  });

  it("says so in server/discover, and to an older client in initialize", async () => {
    const { result } = await modernRpc(alice.token, "server/discover", {});
    expect(result.capabilities).toMatchObject({ events: {}, extensions: { "io.modelcontextprotocol/events": {} } });
    const old = await rpc(alice.token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(old.capabilities).toMatchObject({ events: {} });
    expect((await rpc(alice.token, "events/list")).events).toHaveLength(2);
  });

  it("refuses push in the extension's words", async () => {
    expect((await modernRpc(alice.token, "events/stream", { name: "order.created" })).error).toMatchObject({ code: -32026, data: { feature: "deliveryMode", value: "push" } });
  });

  it("refuses a request whose Mcp-Name header says something else", async () => {
    const send = (name: string | undefined) =>
      postMcp({ jsonrpc: "2.0", id: 9, method: "events/poll", params: { name: "order.created", _meta: MODERN_REQUEST.meta } }, alice.token, { ...MODERN_REQUEST.headers, "Mcp-Method": "events/poll", ...(name && { "Mcp-Name": name }) });
    for (const name of [undefined, "sales.threshold_reached"]) {
      const res = await send(name);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ id: 9, error: { code: -32020 } });
    }
    expect((await send("order.created")).status).toBe(200);
    expect((await send(`=?base64?${btoa("order.created")}?=`)).status).not.toBe(400);
  });
});

describe("events/poll", () => {
  const poll = async (user: SignedIn, params: Record<string, unknown> = {}) => modernRpc(user.token, "events/poll", { name: "order.created", arguments: {}, ...params });

  it("starts from now, then returns each new event once", async () => {
    await sentOrder(alice);
    const first = (await poll(alice, { cursor: null })).result;
    expect(first).toMatchObject({ resultType: "complete", events: [], truncated: false, hasMore: false });
    const one = await sentOrder(alice);
    const two = await sentOrder(alice);
    const second = (await poll(alice, { cursor: first.cursor })).result;
    expect(second.events.map((e: any) => e.data.orderId)).toEqual([one.orderNumber, two.orderNumber]);
    expect(Object.keys(second.events[0]).sort()).toEqual(["data", "eventId", "name", "timestamp"]);
    expect((await poll(alice, { cursor: second.cursor })).result.events).toEqual([]);
    // The same cursor again: the same events with the same IDs.
    expect((await poll(alice, { cursor: first.cursor })).result.events).toEqual(second.events);
  });

  it("pages, filters by total, and leaves out what is too old", async () => {
    const { cursor } = (await poll(alice)).result;
    await sentOrder(alice, 1);
    const big = await sentOrder(alice, 50);
    const page = (await poll(alice, { cursor, maxEvents: 1 })).result;
    expect(page).toMatchObject({ hasMore: true, nextPollMs: 0 });
    expect((await poll(alice, { cursor: page.cursor, maxEvents: 1 })).result).toMatchObject({ hasMore: false, events: [{ data: { orderId: big.orderNumber } }] });
    expect((await poll(alice, { cursor, arguments: { minimumTotal: big.total } })).result.events).toHaveLength(1);
    expect((await poll(alice, { cursor, maxAgeMs: 0 })).result).toMatchObject({ events: [], truncated: true });
    expect((await poll(alice, { cursor: "p999999" })).result).toMatchObject({ events: [], truncated: true });
  });

  it("refuses what it doesn't know, in the extension's words", async () => {
    expect((await poll(alice, { name: "order.deleted" })).error).toMatchObject({ code: -32023, data: { kind: "event" } });
    expect((await poll(alice, { name: "constructor" })).error).toMatchObject({ code: -32023 });
    expect((await poll(alice, { cursor: "p1; DROP TABLE events" })).error).toMatchObject({ code: -32602 });
    expect((await poll(alice, { arguments: { orgId: bob.orgId } })).error).toMatchObject({ code: -32602 });
    expect((await poll(alice, { name: "sales.threshold_reached", arguments: { minimumTotal: 1 } })).error).toMatchObject({ code: -32602 });
  });
});

describe("webhooks", () => {
  it("checks the address first, then delivers a signed event", async () => {
    const { result } = await subscribe(alice);
    expect(result).toMatchObject({ resultType: "complete", id: expect.stringMatching(/^sub_[0-9a-f]{32}$/), truncated: false });
    expect(Date.parse(result.refreshBefore) - Date.now()).toBeGreaterThan(23 * 3_600_000);
    expect(outside.received).toHaveLength(1);
    expect(outside.received[0].body.type).toBe("verification");

    const { orderNumber, total } = await sentOrder(alice);
    expect(await outside.drain()).toEqual([]);
    const [delivery] = outside.events();
    expect(delivery.body).toEqual({ eventId: expect.stringMatching(/^evt_/), name: "order.created", timestamp: expect.any(String), data: { orderId: orderNumber, total, customer: customer.name }, cursor: expect.stringMatching(/^p\d+$/) });
    expect(delivery.headers.get("X-MCP-Subscription-Id")).toBe(result.id);
    expect(delivery.headers.get("webhook-id")).toBe(delivery.body.eventId);
    const time = Number(delivery.headers.get("webhook-timestamp"));
    expect(Math.abs(time - Date.now() / 1000)).toBeLessThan(10);
    expect(delivery.headers.get("webhook-signature")).toBe(await sign(SECRET, delivery.body.eventId, time, delivery.raw));
  });

  it("signs as the Standard Webhooks specification's own example does", async () => {
    expect(await sign(`whsec_${"MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"}` /* public example */, "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}')).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("the same message twice, or both at once, delivers once", async () => {
    await subscribe(alice);
    await sentOrder(alice);
    const messages = [...outside.waiting];
    await Promise.all([outside.drain(), deliver(messages)]);
    outside.waiting.push(...messages, ...messages);
    await outside.drain();
    expect(outside.events()).toHaveLength(1);
  });

  it("a receiver that is down gets the event later, under the same ID and in order", async () => {
    await subscribe(alice);
    outside.answer = () => new Response("secret stack trace", { status: 503 });
    const first = await sentOrder(alice);
    const [again] = await outside.drain();
    expect(again).toMatchObject({ message: { kind: "subscription" }, delaySeconds: 30 });
    const second = await sentOrder(alice);
    outside.waiting.length = 0; // even the second message getting lost does no harm
    outside.answer = () => new Response(null, { status: 200 });
    expect(await deliver([again.message], 2)).toEqual([]);
    const sent = outside.events();
    expect(sent.map((d) => d.body.data.orderId)).toEqual([first.orderNumber, first.orderNumber, second.orderNumber]);
    expect(sent[0].headers.get("webhook-id")).toBe(sent[1].headers.get("webhook-id"));
  });

  it("after the last try it waits for a refresh, which reports the trouble and catches up", async () => {
    const { result } = await subscribe(alice);
    outside.answer = () => new Response("secret stack trace", { status: 500 });
    await sentOrder(alice);
    expect(await outside.drain(5)).toEqual([]);
    expect(await stored(alice, result.id)).toMatchObject({ active: false, lastError: "http_5xx", claim: null });

    outside.answer = () => new Response(null, { status: 200 });
    outside.received = [];
    const refreshed = (await subscribe(alice)).result;
    expect(refreshed.id).toBe(result.id);
    expect(refreshed.cursor).toBe(result.cursor); // not past the event still waiting
    expect(refreshed.deliveryStatus).toMatchObject({ active: false, lastError: "http_5xx", failedSince: expect.any(String) });
    expect(JSON.stringify(refreshed)).not.toContain("stack trace");
    await outside.drain();
    expect(outside.events()).toHaveLength(1);
    expect(outside.received).toHaveLength(1); // no second check of the address within a day
    expect((await subscribe(alice)).result.deliveryStatus).toMatchObject({ active: true, lastError: null });
  });

  it.each([410, 413])("%i drops that event only", async (status) => {
    await subscribe(alice);
    await sentOrder(alice);
    outside.answer = () => new Response(null, { status });
    expect(await outside.drain()).toEqual([]);
    outside.answer = () => new Response(null, { status: 200 });
    const next = await sentOrder(alice);
    await outside.drain();
    expect(outside.events().map((d) => d.body.data.orderId).at(-1)).toBe(next.orderNumber);
    expect(outside.events()).toHaveLength(2);
  });

  it("delivers at most 5 events for one message, then asks for another turn", async () => {
    await subscribe(alice);
    for (let i = 0; i < 7; i++) await sentOrder(alice);
    const [message] = outside.waiting;
    outside.waiting.length = 0;
    await deliver([message]); // finds the subscription
    const [turn] = outside.waiting.splice(0);
    await deliver([turn]);
    expect(outside.events()).toHaveLength(5);
    expect(outside.waiting).toHaveLength(1);
    await outside.drain();
    expect(outside.events()).toHaveLength(7);
    expect(new Set(outside.events().map((d) => d.body.eventId)).size).toBe(7);
  });

  it("only sends orders that fit the filter, and a new secret comes with the old one for a while", async () => {
    const { result } = await subscribe(alice, { arguments: { minimumTotal: price * 10 } });
    await sentOrder(alice, 1);
    await outside.drain();
    expect(outside.events()).toEqual([]);
    const other = secretOf(9);
    expect((await subscribe(alice, { arguments: { minimumTotal: price * 10 } }, HOOK, other)).result.id).toBe(result.id);
    await sentOrder(alice, 10);
    await outside.drain();
    const [{ headers, raw, body }] = outside.events();
    const time = Number(headers.get("webhook-timestamp"));
    expect(headers.get("webhook-signature")).toBe(`${await sign(other, body.eventId, time, raw)} ${await sign(SECRET, body.eventId, time, raw)}`);
  });

  it("starts from an old cursor when asked", async () => {
    const { cursor } = (await modernRpc(alice.token, "events/poll", { name: "order.created" })).result;
    const missed = await sentOrder(alice);
    outside.waiting.length = 0;
    await subscribe(alice, { cursor });
    await outside.drain();
    expect(outside.events().map((d) => d.body.data.orderId)).toEqual([missed.orderNumber]);
  });

  it("tells a subscriber about a month's target once, not again when it is lowered", async () => {
    await subscribe(alice, { name: "sales.threshold_reached" });
    const add = (threshold: number) =>
      asOwner(
        alice.orgId,
        `INSERT INTO events (org_id, position, event_id, name, event_key, data, caused_by, request_id)
         SELECT $1, max(position) + 1, $2, 'sales.threshold_reached', $2, $3, 'someone', gen_random_uuid() FROM events WHERE org_id = $1`,
        [alice.orgId, `evt_${crypto.randomUUID().replaceAll("-", "")}`, JSON.stringify({ month: "2026-12", total: 9000, threshold })],
      );
    for (const threshold of [5000, 4000, 6000]) {
      await add(threshold);
      await publishPending(shared(alice.orgId));
      await outside.drain();
    }
    expect(outside.events().map((d) => d.body.data.threshold)).toEqual([5000, 6000]);
  });

  it("stops at once after events/unsubscribe, and when it expires", async () => {
    await subscribe(alice);
    const stop = () => modernRpc(alice.token, "events/unsubscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: HOOK } });
    await sentOrder(alice); // already on the queue
    expect((await stop()).result).toBeDefined();
    expect((await stop()).error).toMatchObject({ code: -32023, data: { kind: "subscription" } });
    await outside.drain();

    const { result } = await subscribe(alice, { ttlMs: 1 });
    expect(Date.parse(result.refreshBefore) - Date.now()).toBeGreaterThan(4 * 60_000); // our minimum
    await runInDurableObject(userState(alice), (_, ctx) => {
      const key = `subscription:${result.id}`;
      ctx.storage.kv.put(key, { ...ctx.storage.kv.get<Subscription>(key)!, expiresAt: Date.now() - 1 });
    });
    await sentOrder(alice);
    await outside.drain();
    expect(outside.events()).toEqual([]);
    await runDurableObjectAlarm(userState(alice));
    expect(await runInDurableObject(userState(alice), (_, ctx) => ctx.storage.kv.get(`subscription:${result.id}`))).toBeUndefined();
  });

  it("never grants 'for ever', and has a limit per user", async () => {
    const { result } = await subscribe(alice, { ttlMs: null });
    expect(Date.parse(result.refreshBefore) - Date.now()).toBeLessThanOrEqual(7 * 24 * 3_600_000);
    for (let i = 1; i < MAX_SUBSCRIPTIONS; i++) expect((await subscribe(alice, { arguments: { minimumTotal: i } })).result).toBeDefined();
    expect((await subscribe(alice, { arguments: { minimumTotal: 99 } })).error).toMatchObject({ code: -32025, data: { limit: "subscriptions", max: MAX_SUBSCRIPTIONS } });
  });
});

describe("which addresses we send to", () => {
  it.each([
    "http://hooks.receiver-one.com/", "https://localhost/", "https://127.0.0.1/", "https://2130706433/", "https://0x7f.1/", "https://[::1]/", "https://[::ffff:10.0.0.1]/",
    "https://169.254.169.254/latest/meta-data", "https://printer.local/", "https://db.internal/", "https://db.internal./", "https://intranet/", "https://user:pass@hooks.receiver-one.com/",
    "https://hooks.receiver-one.com:8443/", "ftp://hooks.receiver-one.com/", "not a url", "https://8.8.8.8/",
  ])("refuses %s before anything is sent", async (url) => {
    expect(callbackUrlProblem(url)).not.toBeNull();
    expect((await subscribe(alice, {}, url)).error).toMatchObject({ code: -32602 });
    expect(outside.received).toEqual([]);
  });

  it("knows public addresses from private ones", () => {
    for (const ip of ["8.8.8.8", "172.15.0.1", "172.32.0.1", "100.63.0.1", "2606:4700::1111", "2a00:1450:4001::1"]) expect(isPublicAddress(ip), ip).toBe(true);
    for (const ip of ["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::", "2001:db8::1", "2001::1", "999.1.1.1", "", "x"]) expect(isPublicAddress(ip), ip).toBe(false);
  });

  it("refuses a public name with even one private address, at the start and again at every delivery", async () => {
    outside.addresses["hooks.sneaky-host.com"] = ["93.184.215.14", "10.0.0.5"];
    expect((await subscribe(alice, {}, "https://hooks.sneaky-host.com/")).error).toMatchObject({ code: -32027, data: { reason: "connection_refused" } });
    await subscribe(alice);
    outside.received = [];
    outside.addresses["hooks.receiver-one.com"] = ["fd00::1"]; // the name moved after the check
    await sentOrder(alice);
    expect(await outside.drain()).toHaveLength(1);
    expect(outside.received).toEqual([]);
  });

  it("doesn't follow a redirect, and needs the exact word back", async () => {
    for (const [echo, reason] of [
      [() => new Response(null, { status: 302, headers: { Location: "http://10.0.0.1/" } }), "http_4xx"],
      [() => Response.json({ challenge: "something else" }), "challenge_failed"],
      [() => new Response("ok"), "challenge_failed"],
      [() => new Response("null"), "challenge_failed"],
      [() => new Response("x".repeat(100_000)), "challenge_failed"],
      [() => new Response(null, { status: 500 }), "http_5xx"],
      [() => { throw new DOMException("late", "TimeoutError"); }, "timeout"],
    ] as [() => Response, string][]) {
      outside.echo = echo;
      expect((await subscribe(alice, {}, "https://other.receiver-two.com/")).error).toMatchObject({ code: -32027, data: { reason } });
    }
    expect(outside.received.every((d) => d.url === "https://other.receiver-two.com/")).toBe(true);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => !String(url).includes("dns")).every(([, init]) => init?.redirect === "manual")).toBe(true);
  });

  it("refuses a bad secret and other modes", async () => {
    for (const secret of ["", "whsec_", "whsec_c2hvcnQ=", `whsec_${btoa("x".repeat(65))}`, "hunter2".repeat(8)]) expect((await subscribe(alice, {}, HOOK, secret)).error).toMatchObject({ code: -32602 });
    expect((await modernRpc(alice.token, "events/subscribe", { name: "order.created", delivery: { mode: "push", url: HOOK, secret: SECRET } })).error).toMatchObject({ code: -32026 });
  });
});

describe("the extension's own schema (test/fixtures/events-schema.json, from its repository)", () => {
  type Name = keyof (typeof eventsSchema)["$defs"];
  const fits = (name: Name, value: unknown) => z.fromJSONSchema({ ...eventsSchema, $ref: `#/$defs/${name}` } as never).safeParse(value);

  it("accepts every answer, delivery and error of ours, and would notice a wrong one", async () => {
    const problems: string[] = [];
    const check = (name: Name, value: unknown) => {
      const result = fits(name, value);
      if (!result.success) problems.push(`${name}: ${z.prettifyError(result.error)}`);
    };
    const { cursor } = (await modernRpc(alice.token, "events/poll", { name: "order.created" })).result;
    check("ListEventsResult", (await modernRpc(alice.token, "events/list", {})).result);
    const fresh = "https://fresh.receiver-four.com/"; // not checked before, so the check is sent too
    await subscribe(alice, {}, fresh);
    outside.answer = () => new Response(null, { status: 500 });
    await sentOrder(alice);
    await outside.drain(5);
    check("SubscribeEventsResult", (await subscribe(alice, {}, fresh)).result);
    const polled = (await modernRpc(alice.token, "events/poll", { name: "order.created", cursor })).result;
    expect(polled.events).toHaveLength(1);
    check("PollEventsResult", polled);
    check("EventOccurrence", outside.events()[0].body);
    check("WebhookVerificationEnvelope", outside.received[0].body);
    check("NotFoundError", (await modernRpc(alice.token, "events/poll", { name: "x" })).error);
    check("UnsupportedError", (await modernRpc(alice.token, "events/stream", { name: "order.created" })).error);
    outside.echo = () => new Response(null, { status: 404 });
    check("CallbackEndpointError", (await subscribe(alice, {}, "https://other.receiver-two.com/")).error);
    expect(problems).toEqual([]);
    expect(fits("PollEventsResult", { ...polled, hasMore: "no" }).success).toBe(false); // control
    expect(fits("NotFoundError", { code: -1, message: "x" }).success).toBe(false);
  });
});

describe("list_recent_events", () => {
  it("returns the same events, newest first, and only what is new after a given one", async () => {
    const one = await sentOrder(alice);
    const first = (await callTool(alice, "list_recent_events", { limit: 1 })).structuredContent;
    expect(first).toMatchObject({ hasMore: true, events: [{ name: "order.created", data: { orderId: one.orderNumber } }] });
    const two = await sentOrder(alice);
    const three = await sentOrder(alice);
    const news = await callTool(alice, "list_recent_events", { after: first.events[0].eventId, name: "order.created" });
    expect(news.structuredContent.events.map((e: any) => e.data.orderId)).toEqual([three.orderNumber, two.orderNumber]);
    expect(news.content[0].text).toContain(three.orderNumber);
  });

  it("offers the next step when a target was passed, but starts nothing", async () => {
    const { content } = await callTool(alice, "list_recent_events", { name: "sales.threshold_reached" });
    expect(content[0].text).toMatch(/get_sales_summary.*generate_sales_report.*Wait for the user/s);
  });
});

describe("one company and another", () => {
  it("an event reaches every subscriber of its company and nobody in another", async () => {
    const [aliceHook, bobHook] = ["https://alice.receiver-one.com/", "https://bob.receiver-two.com/"];
    await subscribe(alice, {}, aliceHook);
    await subscribe(bob, {}, bobHook);
    const a = await sentOrder(alice);
    const b = await sentOrder(bob);
    await outside.drain();
    const seenAt = (url: string) => outside.events().filter((d) => d.url === url).map((d) => d.headers.get("X-MCP-Subscription-Id"));
    expect(seenAt(aliceHook)).toHaveLength(1);
    expect(seenAt(bobHook)).toHaveLength(1);
    const ids = async (user: SignedIn) => new Set((await eventsOf(user)).map((e) => e.event_id));
    expect((await ids(alice)).has(outside.events().find((d) => d.url === aliceHook)!.body.eventId)).toBe(true);
    expect((await ids(bob)).has(outside.events().find((d) => d.url === bobHook)!.body.eventId)).toBe(true);
    expect([a.orderNumber, b.orderNumber]).toHaveLength(2);
  });

  it("polling and list_recent_events with the other company's cursor or event ID show only your own", async () => {
    await sentOrder(alice);
    const bobs = (await eventsOf(bob)).map((e) => e.event_id);
    const alices = (await eventsOf(alice)).map((e) => e.event_id);
    const polled = (await modernRpc(bob.token, "events/poll", { name: "order.created", cursor: "p0" })).result.events;
    expect(polled.length).toBeGreaterThan(0);
    for (const { eventId } of polled) expect(bobs).toContain(eventId);
    const listed = (await callTool(bob, "list_recent_events", { after: alices.at(-1), limit: 50 })).structuredContent.events;
    for (const { eventId } of listed) expect(alices).not.toContain(eventId);
  });

  it("the same address, event and arguments are two subscriptions, and neither can end the other's", async () => {
    const a = (await subscribe(alice)).result.id;
    const b = (await subscribe(bob)).result.id;
    expect(a).not.toBe(b);
    await modernRpc(bob.token, "events/unsubscribe", { name: "order.created", arguments: {}, delivery: { url: HOOK } });
    expect(await stored(alice, a)).not.toBeNull();
    expect(await stored(bob, b)).toBeNull();
  });

  it("a message with the company, person or IDs changed delivers nothing", async () => {
    const { result } = await subscribe(alice);
    await subscribe(bob, {}, "https://bob.receiver-two.com/");
    outside.received = [];
    await sentOrder(alice);
    const [event] = outside.waiting.splice(0) as { kind: "event"; tenant: { orgId: string; userId: string; requestId: string }; eventId: string }[];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await deliver([
      { ...event, tenant: { ...event.tenant, orgId: bob.orgId } }, // Alice's event as Bob's company
      { kind: "subscription", tenant: { ...event.tenant, orgId: bob.orgId, userId: bob.userId }, subscriptionId: result.id }, // Alice's subscription as Bob
      { kind: "subscription", tenant: { ...event.tenant, orgId: bob.orgId }, subscriptionId: result.id }, // Alice in Bob's company
      { ...event, tenant: { ...event.tenant, orgId: "x:y" } },
      { ...event, extra: 1 },
      null,
    ]);
    expect(outside.waiting).toEqual([]);
    expect(outside.received).toEqual([]);
    expect(errors).toHaveBeenCalled();
  });

  it("someone removed between the order and the delivery gets nothing but the notice that it is over", async () => {
    const carol = await signUpAndConnect();
    await testEnv.AUTH_DB.prepare('INSERT INTO "member" ("id", "userId", "organizationId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), carol.userId, alice.orgId, "member", new Date().toISOString()).run();
    const member = { orgId: alice.orgId, userId: carol.userId };
    const url = "https://carol.receiver-three.com/";
    const add = (id: string) => userState(member).saveSubscription({ id, name: "order.created", filter: {}, url, secret: SECRET, position: 0, expiresAt: Date.now() + 3_600_000 });
    const id = `sub_${"c".repeat(32)}`;
    await add(id);
    await sentOrder(alice);
    await deliver(outside.waiting.splice(0)); // the subscription's message is now waiting
    expect(outside.waiting).toMatchObject([{ kind: "subscription", tenant: member }]);

    const removed = await callTool(alice, "remove_member", { email: carol.email });
    expect(removed.isError).toBeFalsy();
    expect(outside.waiting.map((m) => m.kind)).toEqual(["subscription", "member_removed"]);
    await outside.drain();
    expect(outside.events()).toEqual([]);
    expect(outside.received).toHaveLength(1);
    expect(outside.received[0]).toMatchObject({ url, body: { type: "terminated", error: { code: -32024 } } });
    expect(outside.received[0].headers.get("webhook-id")).toMatch(/^msg_terminated_/);
    expect(await userState(member).getSubscription(id)).toBeNull();

    // Even with a subscription left behind, later events don't look for them.
    await add(id);
    await sentOrder(alice);
    await outside.drain();
    expect(outside.received).toHaveLength(1);
  });

  it("no secret, address or customer reaches the log or the queue", async () => {
    const lines: string[] = [];
    for (const level of ["log", "error"] as const) vi.spyOn(console, level).mockImplementation((line) => void lines.push(String(line)));
    await subscribe(alice);
    outside.answer = () => new Response(null, { status: 500 });
    await sentOrder(alice);
    const queued = JSON.stringify(outside.waiting);
    await outside.drain();
    const all = lines.join("\n") + queued + JSON.stringify(outside.waiting);
    expect(all).toContain("event_delivery");
    for (const hidden of [SECRET, SECRET.slice(6), HOOK, "receiver-one", customer.name, customer.email]) expect(all).not.toContain(hidden);
  });
});

describe("through the real local queue", () => {
  it("create_order answers, and the event arrives by itself", async () => {
    await subscribe(alice);
    vi.mocked(testEnv.SALES_EVENTS.sendBatch).mockRestore();
    const { orderNumber } = (await order(alice)).structuredContent;
    await vi.waitUntil(() => outside.events().length > 0, { timeout: 20_000, interval: 200 });
    expect(outside.events()[0].body.data.orderId).toBe(orderNumber);
  });
});
