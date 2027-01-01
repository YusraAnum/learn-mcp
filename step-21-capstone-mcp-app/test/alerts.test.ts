// The inbox of alerts: Yusra's rule in NOTES.md, decision 21.
import { beforeEach, describe, expect, it } from "vitest";
import { runInDurableObject } from "cloudflare:test";
import { forTenant } from "../src/db";
import { userState } from "../src/state";
import { callTool, colleagueOf, ownerClient, shared } from "./helpers/companies";
import { signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

let boss: SignedIn;
let helper: SignedIn;

// 60 packets of sugar with a reorder level of 45: enough, so nothing is new.
beforeEach(async () => {
  boss = await signUpAndConnect(undefined, { name: "Boss" });
  helper = await colleagueOf(boss, "member");
  await ok(boss, "save_supplier", { name: "Grocer", phone: "0300 1234567" });
  await ok(boss, "save_product", { name: "Sugar", unit: "packets", supplier: "grocer", openingStock: 60 });
  await ok(boss, "set_reorder_level", { product: "sugar", reorderLevel: 45, deliveryDays: 2 });
  for (const user of [boss, helper]) await runInDurableObject(userState(user), (_, state) => void state.storage.kv.delete("writes"));
});

async function ok(user: SignedIn, tool: string, args: Record<string, unknown> = {}) {
  const answer = await callTool(user, tool, args);
  expect(answer.isError, answer.content[0].text).toBeFalsy();
  return answer.structuredContent;
}
const sell = (quantity: number) => ok(helper, "record_daily_sales", { sales: [{ product: "sugar", quantity }] });
const receive = (quantity: number) => ok(helper, "receive_goods", { items: [{ product: "sugar", quantity }] });
type Alert = { alert: number; kind: string; open: boolean; read: boolean; product: { stock: number } | null };
const unread = async (): Promise<Alert[]> => (await ok(helper, "list_alerts")).alerts;
const everyAlert = async (): Promise<Alert[]> => (await ok(helper, "list_alerts", { includeRead: true })).alerts;
const seen = (...alerts: number[]) => ok(boss, "mark_alerts_read", { alerts });
/** As the database owner: days can't be waited for in a test. */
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

describe("low stock: once, until it was refilled (decision 21)", () => {
  it("45 makes an alert, 31 and 17 make no second one, and the one shows today's stock", async () => {
    expect(await unread()).toEqual([]);
    await sell(15);
    expect(await unread()).toMatchObject([{ alert: 1, kind: "stock_low", product: { stock: 45 } }]);
    await sell(14);
    await sell(14);
    expect(await unread()).toMatchObject([{ alert: 1, product: { stock: 17 } }]);
    expect(await everyAlert()).toHaveLength(1);
  });

  it("read and still low: silent. Refilled, and low again: a new alert", async () => {
    await sell(15);
    await seen(1);
    await sell(14);
    expect(await unread()).toEqual([]);
    await receive(49); // 31 + 49 = 80
    expect(await unread()).toEqual([]);
    await sell(35); // 45 again
    expect(await unread()).toMatchObject([{ alert: 2, open: true, product: { stock: 45 } }]);
  });

  it("refilled and low again before anyone read it: the same alert, not a second one", async () => {
    await sell(15);
    await receive(35);
    expect(await unread()).toMatchObject([{ alert: 1, open: false, product: { stock: 80 } }]); // not lost
    expect((await callTool(boss, "list_alerts")).content[0].text).toContain("was low, and is above its reorder level again");
    await sell(40);
    expect(await unread()).toMatchObject([{ alert: 1, open: true, product: { stock: 40 } }]);
    expect(await everyAlert()).toHaveLength(1);
  });

  it("46 is not low, and neither is a product that never had stock", async () => {
    await sell(14);
    await ok(boss, "save_product", { name: "New tea", unit: "packets" });
    expect(await unread()).toEqual([]);
  });

  it("two changes at the same moment make one alert", async () => {
    await Promise.all([sell(20), ok(boss, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 1 }] })]);
    await sell(20);
    expect((await everyAlert()).filter((a) => a.kind === "stock_low")).toHaveLength(1);
  });

  it("the database itself refuses a second open alert, a changed subject and a deleted row", async () => {
    await sell(15);
    const run = (sql: string) => forTenant(shared(boss.orgId), (db) => db.query(sql), { write: true });
    await expect(run("INSERT INTO alerts (org_id, alert_number, kind, product_id) SELECT org_id, 9, kind, product_id FROM alerts")).rejects.toMatchObject({ code: "23505" });
    await expect(run("UPDATE alerts SET kind = 'order_late'")).rejects.toMatchObject({ code: "42501" });
    await expect(run("DELETE FROM alerts")).rejects.toMatchObject({ code: "42501" });
  });
});

describe("who reads, and when", () => {
  it("only the manager marks alerts as read, and looking doesn't", async () => {
    await sell(15);
    await ok(boss, "list_alerts");
    expect(await unread()).toHaveLength(1);
    const refused = await callTool(helper, "mark_alerts_read", { alerts: [1] });
    expect(refused.isError).toBe(true);
    expect(await unread()).toHaveLength(1);
    expect(await seen(1)).toEqual({ read: [1], unread: 0 });
    expect(await seen(1)).toEqual({ read: [1], unread: 0 });
  });

  it("the evening's sales end with what is new, and with nothing once it was seen", async () => {
    const first = await callTool(helper, "record_daily_sales", { sales: [{ product: "sugar", quantity: 15 }] });
    expect(first.content[0].text).toContain('low stock: 45 packets of "Sugar" now, reorder level 45');
    await seen(1);
    const second = await callTool(helper, "record_daily_sales", { sales: [{ product: "sugar", quantity: 1 }] });
    expect(second.content[0].text).not.toContain("Unread alerts");
  });
});

describe("what waits, and what is late", () => {
  it("an order and a request make an alert until the manager decides", async () => {
    await ok(helper, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 30 }] });
    const { request } = await ok(helper, "request_stock_adjustment", { product: "sugar", kind: "damaged", quantity: 2, reason: "Wet" });
    expect((await unread()).map((a) => a.kind).sort()).toEqual(["order_waiting", "request_waiting"]);
    await ok(boss, "approve_purchase_order", { order: 1, decision: "approve" });
    await ok(boss, "decide_stock_request", { request, decision: "reject" });
    expect(await unread()).toEqual([]); // whoever decided has seen it
    expect(await everyAlert()).toMatchObject([{ read: true, open: false }, { read: true, open: false }]);
  });

  it("a late order makes one alert, with the phone number, and ends when everything came", async () => {
    await ok(helper, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 30 }] });
    await ok(boss, "approve_purchase_order", { order: 1, decision: "approve" });
    await asOwner("UPDATE purchase_orders SET expected_on = current_date - 3 WHERE org_id = $1");
    await sell(1);
    await sell(1);
    const answer = await callTool(boss, "list_alerts");
    expect(answer.structuredContent.alerts).toMatchObject([{ kind: "order_late", order: { order: 1, supplier: "Grocer" } }]);
    expect(answer.content[0].text).toContain("0300 1234567");
    await ok(helper, "receive_goods", { order: 1, items: [{ product: "sugar", quantity: 28 }] });
    expect(await unread()).toMatchObject([{ open: true }]);
    await ok(helper, "receive_goods", { order: 1 });
    expect(await unread()).toMatchObject([{ open: false }]);
  });

  it("an order of another shop makes no alert here", async () => {
    const other = await signUpAndConnect(undefined, { name: "Other" });
    await ok(other, "save_supplier", { name: "Grocer", phone: "0300 7654321" });
    await ok(other, "save_product", { name: "Sugar", unit: "packets", openingStock: 1 });
    await ok(other, "set_reorder_level", { product: "sugar", reorderLevel: 45, deliveryDays: 2 });
    expect((await ok(other, "list_alerts")).alerts).toHaveLength(1);
    expect(await unread()).toEqual([]);
  });
});
