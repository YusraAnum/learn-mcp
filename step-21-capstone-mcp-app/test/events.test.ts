// The news for AI apps that support MCP events: Yusra's rule in NOTES.md, decision 23.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runInDurableObject } from "cloudflare:test";
import { z } from "zod";
import { userState } from "../src/state";
import { callTool, colleagueOf, ownerClient } from "./helpers/companies";
import { MODERN_REQUEST, modernRpc, postMcp, rpc, signUpAndConnect, type SignedIn } from "./helpers/mcp-client";
import eventsSchema from "./fixtures/events-schema.json";

const PHONE = "0300 1234567";
let boss: SignedIn;
let helper: SignedIn;

/** A shop with 60 packets of sugar and a reorder level of 45. */
async function shop(): Promise<SignedIn> {
  const user = await signUpAndConnect(undefined, { name: "Boss" });
  await ok(user, "save_supplier", { name: "Grocer Karim", phone: PHONE });
  await ok(user, "save_product", { name: "Sugar", unit: "packets", supplier: "grocer karim", openingStock: 60 });
  await ok(user, "set_reorder_level", { product: "sugar", reorderLevel: 45, deliveryDays: 2 });
  return user;
}
beforeEach(async () => {
  boss = await shop();
  helper = await colleagueOf(boss, "member");
  await runInDurableObject(userState(boss), (_, state) => void state.storage.kv.delete("writes"));
});

async function ok(user: SignedIn, tool: string, args: Record<string, unknown> = {}) {
  const answer = await callTool(user, tool, args);
  expect(answer.isError, answer.content[0].text).toBeFalsy();
  return answer.structuredContent;
}
const sell = (quantity: number, user = helper) => ok(user, "record_daily_sales", { sales: [{ product: "sugar", quantity }] });
const receive = (quantity: number) => ok(helper, "receive_goods", { items: [{ product: "sugar", quantity }] });
const order = (quantity = 1) => ok(helper, "create_purchase_order", { supplier: "grocer karim", items: [{ product: "sugar", quantity }] });
const poll = (user: SignedIn, name: string, params: Record<string, unknown> = {}) => modernRpc(user.token, "events/poll", { name, arguments: {}, ...params });
/** What has come since the cursor, and the next cursor. */
const news = async (name: string, cursor: string | null, user = boss) => (await poll(user, name, { cursor })).result;
async function asOwner(sql: string) {
  const owner = await ownerClient();
  try {
    await owner.query("BEGIN");
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [boss.orgId]);
    await owner.query(sql, [boss.orgId]);
    await owner.query("COMMIT");
  } finally {
    await owner.end();
  }
}

describe("what an event says (decision 23)", () => {
  it("names the product, what is left and the level, and nothing about the supplier or an order", async () => {
    const start = await news("stock.low", null);
    expect(start).toMatchObject({ events: [], truncated: false, hasMore: false });
    await order(30);
    await sell(52);
    const { events } = await news("stock.low", start.cursor);
    expect(events).toEqual([{ eventId: expect.stringMatching(/^alert-\d+-\d+$/), name: "stock.low", timestamp: expect.any(String), data: { alert: expect.any(Number), product: "Sugar", unit: "packets", stock: 8, reorderLevel: 45 } }]);
  });

  it("no event of any kind carries a supplier, a phone number, a reason or a person", async () => {
    const start = (await news("stock.low", null)).cursor;
    await sell(20);
    await order();
    await ok(helper, "request_stock_adjustment", { product: "sugar", quantity: 2, kind: "damaged", reason: "the cat of Mrs Farida" });
    await order();
    await ok(boss, "approve_purchase_order", { order: 2, decision: "approve" });
    await asOwner("UPDATE purchase_orders SET expected_on = current_date - 3 WHERE org_id = $1 AND order_number = 2");
    await sell(1);
    const all = await Promise.all(["stock.low", "order.waiting", "delivery.late", "request.waiting"].map((name) => news(name, start)));
    expect(all.map((page) => page.events.length)).toEqual([1, 1, 1, 1]);
    expect(all[1].events[0].data).toEqual({ alert: expect.any(Number), order: 1 });
    expect(all[2].events[0].data).toEqual({ alert: expect.any(Number), order: 2, expectedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(all[3].events[0].data).toEqual({ alert: expect.any(Number), request: 1, product: "Sugar", unit: "packets", change: -2 });
    const text = JSON.stringify(all);
    for (const inside of ["Karim", PHONE, "Farida", "Boss", helper.email, boss.userId, helper.userId, boss.orgId]) expect(text).not.toContain(inside);
  });
});

describe("when an event comes", () => {
  it("once, and the same cursor gives the same event with the same ID", async () => {
    const start = (await news("stock.low", null)).cursor;
    await sell(15);
    const first = await news("stock.low", start);
    await sell(14); // lower still: no second event
    expect((await news("stock.low", first.cursor)).events).toEqual([]);
    const again = await news("stock.low", start);
    expect(again.events.map((e: any) => e.eventId)).toEqual(first.events.map((e: any) => e.eventId));
  });

  it("not about what was refilled or read in the meantime, and the next shortage is heard again", async () => {
    const start = (await news("stock.low", null)).cursor;
    await sell(15);
    await receive(35);
    const refilled = await news("stock.low", start);
    expect(refilled.events).toEqual([]); // "sugar is low" would be untrue now
    await sell(40); // the same unread alert, back again
    const back = await news("stock.low", refilled.cursor);
    expect(back.events).toMatchObject([{ data: { alert: 1, stock: 40 } }]);
    await ok(boss, "mark_alerts_read", { alerts: [1] });
    expect((await news("stock.low", start)).events).toEqual([]);
    expect((await ok(boss, "list_alerts", { includeRead: true })).alerts).toHaveLength(1); // the inbox keeps one
  });

  it("five changes at the same moment give five places, and none is missed", async () => {
    const start = (await news("order.waiting", null)).cursor;
    // Five different goods: a second order for the same ones asks first (decision 20).
    const goods = ["rice", "salt", "tea", "flour", "soap"];
    for (const name of goods) await ok(boss, "save_product", { name, unit: "packets" });
    await Promise.all(goods.map((product) => ok(helper, "create_purchase_order", { supplier: "grocer karim", items: [{ product, quantity: 1 }] })));
    const seen: number[] = [];
    let cursor = start;
    for (let more = true; more; ) {
      const page = (await poll(boss, "order.waiting", { cursor, maxEvents: 2 })).result;
      seen.push(...page.events.map((e: any) => e.data.order));
      expect(page.nextPollMs).toBe(page.hasMore ? 0 : 60_000);
      ({ cursor, hasMore: more } = page);
    }
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("says so when something too old is left out, or a place was never given", async () => {
    const start = (await news("stock.low", null)).cursor;
    await sell(15);
    await asOwner("UPDATE alerts SET raised_at = now() - interval '2 hours' WHERE org_id = $1");
    expect((await poll(boss, "stock.low", { cursor: start, maxAgeMs: 3_600_000 })).result).toMatchObject({ events: [], truncated: true });
    expect((await poll(boss, "stock.low", { cursor: start, maxAgeMs: 3 * 3_600_000 })).result).toMatchObject({ events: [{}], truncated: false });
    expect(await news("stock.low", "p999999")).toMatchObject({ events: [], truncated: true });
  });
});

describe("one shop and another", () => {
  it("another shop's cursor shows only your own news, and its news never reaches you", async () => {
    const other = await shop();
    const [mine, theirs] = [(await news("stock.low", null)).cursor, (await news("stock.low", null, other)).cursor];
    await sell(15);
    await sell(25, other);
    expect((await news("stock.low", theirs)).events).toMatchObject([{ data: { stock: 45 } }]);
    expect((await news("stock.low", mine, other)).events).toMatchObject([{ data: { stock: 35 } }]);
    expect((await news("stock.low", "p0", other)).events).toHaveLength(1);
  });

  it("no parameter can name a company or a person", async () => {
    const other = await shop();
    for (const key of ["orgId", "org_id", "userId", "company"]) expect((await poll(boss, "stock.low", { arguments: { [key]: other.orgId } })).error).toMatchObject({ code: -32602 });
  });

  it("someone who was removed hears nothing more, and a call without a sign-in is refused", async () => {
    const start = (await news("stock.low", null, helper)).cursor;
    await sell(15);
    await ok(boss, "remove_member", { email: helper.email });
    const body = { jsonrpc: "2.0", id: 1, method: "events/poll", params: { name: "stock.low", cursor: start, _meta: MODERN_REQUEST.meta } };
    const headers = { ...MODERN_REQUEST.headers, "Mcp-Method": "events/poll", "Mcp-Name": "stock.low" };
    expect((await postMcp(body, helper.token, headers)).status).toBe(403);
    expect((await postMcp(body, undefined, headers)).status).toBe(401);
  });
});

describe("the extension", () => {
  it("is announced, and offers four events by poll only", async () => {
    const { result } = await modernRpc(boss.token, "server/discover", {});
    expect(result.capabilities).toMatchObject({ events: {}, extensions: { "io.modelcontextprotocol/events": {} } });
    const { events } = (await modernRpc(boss.token, "events/list", {})).result;
    expect(events.map((e: any) => [e.name, e.delivery])).toEqual(["stock.low", "order.waiting", "delivery.late", "request.waiting"].map((name) => [name, ["poll"]]));
    expect((await rpc(boss.token, "events/list")).events).toHaveLength(4); // an older client
  });

  it("never calls an address that an app gives", async () => {
    const out = vi.spyOn(globalThis, "fetch");
    const url = "https://hooks.receiver-one.com/in";
    expect((await modernRpc(boss.token, "events/subscribe", { name: "stock.low", arguments: {}, delivery: { mode: "webhook", url, secret: "x" } })).error).toMatchObject({ code: -32026, data: { value: "webhook" } });
    expect((await modernRpc(boss.token, "events/stream", { name: "stock.low" })).error).toMatchObject({ code: -32026, data: { value: "push" } });
    expect(out.mock.calls.filter(([to]) => String(to).includes("receiver-one"))).toEqual([]);
    out.mockRestore();
  });

  it("refuses an unknown event, a made-up cursor and a header that says something else", async () => {
    for (const name of ["stock.high", "constructor"]) expect((await poll(boss, name)).error).toMatchObject({ code: -32023, data: { kind: "event" } });
    expect((await poll(boss, "stock.low", { cursor: "p1; DROP TABLE alerts" })).error).toMatchObject({ code: -32602 });
    const res = await postMcp({ jsonrpc: "2.0", id: 9, method: "events/poll", params: { name: "stock.low", _meta: MODERN_REQUEST.meta } }, boss.token, { ...MODERN_REQUEST.headers, "Mcp-Method": "events/poll", "Mcp-Name": "delivery.late" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ id: 9, error: { code: -32020 } });
  });

  it("fits the extension's own published schema (test/fixtures/events-schema.json)", async () => {
    const fits = (name: string, value: unknown) => z.fromJSONSchema({ ...eventsSchema, $ref: `#/$defs/${name}` } as never).safeParse(value);
    const start = (await news("stock.low", null)).cursor;
    await sell(15);
    const polled = await news("stock.low", start);
    expect(polled.events).toHaveLength(1);
    for (const [name, value] of [
      ["ListEventsResult", (await modernRpc(boss.token, "events/list", {})).result],
      ["PollEventsResult", polled],
      ["NotFoundError", (await poll(boss, "x")).error],
      ["UnsupportedError", (await modernRpc(boss.token, "events/stream", { name: "stock.low" })).error],
    ] as [string, unknown][]) {
      const result = fits(name, value);
      expect(result.success, `${name}: ${result.error && z.prettifyError(result.error)}`).toBe(true);
    }
    expect(fits("PollEventsResult", { ...polled, hasMore: "no" }).success).toBe(false); // it would notice
  });
});
