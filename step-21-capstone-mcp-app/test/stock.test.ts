// The stock, from the shop's side: what Moiz asked for in the interview
// (CLIENT.md) and what Yusra decided (NOTES.md, "Design decisions").
import { runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { userState } from "../src/state";
import { today } from "../src/tools/stock-store";
import { callOnce, callTool, colleagueOf, shared } from "./helpers/companies";
import { signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

let boss: SignedIn;
let helper: SignedIn;

// A new shop for every test: 10 packets of sugar, and a reorder level of 45.
beforeEach(async () => {
  boss = await signUpAndConnect(undefined, { name: "Boss" });
  helper = await colleagueOf(boss, "member");
  await ok(boss, "save_supplier", { name: "Grocer", phone: "0300 1234567" });
  await ok(boss, "save_product", { name: "Sugar", unit: "packets", supplier: "grocer", openingStock: 10 });
  await ok(boss, "set_reorder_level", { product: "sugar", reorderLevel: 45, deliveryDays: 2 });
  for (const user of [boss, helper]) await runInDurableObject(userState(user), (_, state) => void state.storage.kv.delete("writes"));
});

async function ok(user: SignedIn, tool: string, args: Record<string, unknown> = {}) {
  const answer = await callTool(user, tool, args);
  expect(answer.isError, answer.content[0].text).toBeFalsy();
  return answer.structuredContent;
}
const question = async (user: SignedIn, tool: string, args: Record<string, unknown>): Promise<{ question: string; token: string }> => (await callOnce(user, tool, args))._meta.confirmation;
const refusal = async (user: SignedIn, tool: string, args: Record<string, unknown>): Promise<string> => {
  const answer = await callTool(user, tool, args);
  expect(answer.isError).toBe(true);
  return answer.content[0].text;
};
const sugar = async () => (await ok(boss, "get_stock_level", { product: "sugar" })) as { stock: number; status: string; pending: number };
const sales = (quantity: number) => ({ sales: [{ product: "sugar", quantity }] });
const entries = async () => (await ok(boss, "list_stock_history", { product: "sugar" })).entries as { change: number; kind: string; enteredBy: string; reason: string | null; date: string }[];

describe("more is sold than the record has (decision 11)", () => {
  it("warns first and saves nothing, then records what really happened and asks for a count", async () => {
    const asked = await question(helper, "record_daily_sales", sales(15));
    expect(asked.question).toContain("The record shows only 10, so 5 more were sold than the record can explain. The stock becomes -5");
    expect((await sugar()).stock).toBe(10);

    const saved = await callOnce(helper, "record_daily_sales", { ...sales(15), confirmationToken: asked.token });
    expect(saved.content[0].text).toContain("COUNT NEEDED");
    expect(await sugar()).toMatchObject({ stock: -5, status: "count_needed" });
  });

  it("the count is a new entry, and the sale stays as it was", async () => {
    await ok(helper, "record_daily_sales", sales(15));
    const sent = await ok(helper, "request_stock_adjustment", { product: "sugar", kind: "count_difference", counted: 3, reason: "Counted the shelf" });
    expect(sent.change).toBe(8);
    expect(await sugar()).toMatchObject({ stock: -5, pending: 8 }); // nothing yet
    await ok(boss, "decide_stock_request", { request: sent.request, decision: "approve" });
    expect(await sugar()).toMatchObject({ stock: 3, pending: 0, status: "critical" });
    expect((await entries()).map((e) => [e.kind, e.change])).toEqual([["count_difference", 8], ["sold", -15], ["count_difference", 10]]);
  });
});

describe("the history can't be rewritten (decision 1)", () => {
  it("not even by SQL from the server", async () => {
    for (const sql of ["UPDATE stock_movements SET quantity = 1", "DELETE FROM stock_movements", "TRUNCATE stock_movements", "DELETE FROM stock_requests", "DELETE FROM purchase_orders", "UPDATE stock_requests SET quantity = -1"]) {
      await expect(forTenant(shared(boss.orgId), (db) => db.query(sql), { write: true }), sql).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("each entry has the day in Pakistan and the name of the person in the token (decision 5)", async () => {
    await callTool(helper, "record_daily_sales", { ...sales(2), enteredBy: "Boss", entered_by: boss.userId });
    expect((await entries())[0]).toMatchObject({ kind: "sold", change: -2, enteredBy: "Helper", date: today() });
  });
});

describe("the day's sales (decisions 3 and 6)", () => {
  it("asks when sales of that day are already there, and a yes adds more", async () => {
    await ok(helper, "record_daily_sales", sales(4));
    const again = await question(helper, "record_daily_sales", sales(4));
    expect(again.question).toMatch(/already recorded for this day\. Is this the same entry again, or 4 more\?/);
    expect((await sugar()).stock).toBe(6);
    await callOnce(helper, "record_daily_sales", { ...sales(4), confirmationToken: again.token });
    expect((await sugar()).stock).toBe(2);
  });

  it("the same request sent again counts once", async () => {
    const { token } = await question(helper, "record_daily_sales", sales(4));
    const answers = await Promise.all([1, 2, 3].map(() => callOnce(helper, "record_daily_sales", { ...sales(4), confirmationToken: token })));
    expect(answers.filter((a) => !a.isError)).toHaveLength(1);
    expect((await sugar()).stock).toBe(6);
  });

  it("a yes given before a colleague recorded the same sale no longer counts", async () => {
    const [mine, theirs] = [await question(helper, "record_daily_sales", sales(4)), await question(boss, "record_daily_sales", sales(4))];
    const answers = await Promise.all([callOnce(helper, "record_daily_sales", { ...sales(4), confirmationToken: mine.token }), callOnce(boss, "record_daily_sales", { ...sales(4), confirmationToken: theirs.token })]);
    expect(answers.filter((a) => !a.isError)).toHaveLength(1);
    expect((await sugar()).stock).toBe(6);
  });

  it("saves all products or none, and helps with a name it doesn't know", async () => {
    const text = await refusal(helper, "record_daily_sales", { sales: [{ product: "sugar", quantity: 1 }, { product: "sugar 5 kg", quantity: 1 }] });
    expect(text).toMatch(/no product named "sugar 5 kg".*Nothing was saved.*Close names: "Sugar"/s);
    expect((await sugar()).stock).toBe(10);
  });

  it("counts goods sold by weight exactly", async () => {
    await ok(boss, "save_product", { name: "Lentils", unit: "kg", openingStock: 1 });
    await ok(helper, "record_daily_sales", { sales: [{ product: "lentils", quantity: 0.1 }] });
    await ok(helper, "record_daily_sales", { sales: [{ product: "lentils", quantity: 0.2 }] });
    expect((await ok(boss, "get_stock_level", { product: "lentils" })).stock).toBe(0.7);
  });
});

describe("what is already ordered (decision 20)", () => {
  it("is named with its order wherever stock is low, until it has come", async () => {
    const { order } = await ok(helper, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 60 }] });
    const said = async (tool: string, args = {}) => (await callTool(helper, tool, args)).content[0].text as string;
    for (const [tool, args] of [["get_stock_level", { product: "sugar" }], ["get_low_stock_products", {}], ["show_week_dashboard", {}]] as const) {
      const text = await said(tool, args);
      expect(text, tool).toContain(`60 packets already in order ${order}, which waits for approval`);
      expect(text, tool).toContain("Don't advise a second order");
    }
    expect(await said("show_week_dashboard")).toContain(`order ${order} to "Grocer", waits for approval: 60 packets of "Sugar"`);
    expect(await said("open_reorder_form", { product: "sugar" })).toContain(`already in order ${order}`);

    await ok(boss, "approve_purchase_order", { order, decision: "approve" });
    await ok(helper, "receive_goods", { order, items: [{ product: "sugar", quantity: 20 }] });
    expect(await ok(helper, "get_stock_level", { product: "sugar" })).toMatchObject({ stock: 30, openOrders: [{ order, quantity: 40, waiting: false }] });
    await ok(helper, "receive_goods", { order, items: [{ product: "sugar", quantity: 40 }] });
    expect(await ok(helper, "get_stock_level", { product: "sugar" })).toMatchObject({ stock: 70, openOrders: [] });
    expect(await said("get_low_stock_products")).not.toContain("second order");
  });
});

describe("what is running out (decision 4)", () => {
  it("is low at the reorder level of 45, and not above it", async () => {
    await ok(helper, "receive_goods", { items: [{ product: "sugar", quantity: 47 }] });
    expect(await sugar()).toMatchObject({ stock: 57, reorderLevel: 45, status: "ok" });
    expect(await ok(helper, "get_low_stock_products")).toMatchObject({ products: [], counts: { low: 0, near: 0, all: 1 } });
    await ok(helper, "record_daily_sales", sales(11));
    expect(await sugar()).toMatchObject({ stock: 46, status: "near" });
    await ok(helper, "record_daily_sales", sales(1));
    expect((await ok(helper, "get_low_stock_products")).products).toMatchObject([{ product: "Sugar", stock: 45, status: "low", supplier: "Grocer" }]);
  });

  it("lists every product in pages, without missing one", async () => {
    for (const name of ["Chips", "Milk"]) await ok(boss, "save_product", { name, unit: "packets" });
    const first = await ok(helper, "get_low_stock_products", { show: "all", limit: 2 });
    expect(first.total).toBe(3);
    const second = await ok(helper, "get_low_stock_products", { show: "all", limit: 2, after: first.nextAfter });
    expect([...first.products, ...second.products].map((p: { product: string }) => p.product)).toEqual(["Chips", "Milk", "Sugar"]);
    expect(second.nextAfter).toBeNull();
  });

  it("puts the most urgent first (decision 13), in the list, over pages and in a search", async () => {
    await forTenant(shared(boss.orgId), async (db) => {
      // [name, stock, reorder level]: Yusra's own example, and one of every other kind.
      for (const [name, stock, level] of [["Salt", 60, 10], ["Lentils", 12, 10], ["Cooking Oil", 8, 20], ["Cheeni", 16, 45], ["Ghee", 5, 15], ["Milk", 0, 20], ["Tea", -5, 10]] as const) {
        const [{ id }] = await db.query<{ id: string }>("INSERT INTO products (org_id, name, unit, reorder_level) VALUES ($1, $2, 'packets', $3) RETURNING product_id AS id", [boss.orgId, name, level]);
        if (stock !== 0) await db.query("INSERT INTO stock_movements (org_id, product_id, kind, quantity, happened_on, entered_by) VALUES ($1, $2, 'count_difference', $3, '2026-12-01', 'x')", [boss.orgId, id, stock]);
      }
    }, { write: true });
    // Sugar, from the setup, has 10 of 45.
    const order = ["Tea count_needed", "Milk out", "Sugar critical", "Ghee critical", "Cheeni low", "Cooking Oil low", "Lentils near", "Salt ok"];
    const seen: string[] = [];
    let after: string | null | undefined;
    do {
      const page = await ok(helper, "get_low_stock_products", { show: "all", limit: 3, ...(after && { after }) });
      seen.push(...page.products.map((p: { product: string; status: string }) => `${p.product} ${p.status}`));
      expect(page.counts).toEqual({ low: 6, near: 1, all: 8 });
      after = page.nextAfter;
    } while (after);
    expect(seen).toEqual(order);
    expect((await ok(helper, "get_low_stock_products")).total).toBe(7); // all but the salt
    expect((await ok(helper, "get_low_stock_products", { show: "all", search: "EE" })).products.map((p: { product: string }) => p.product)).toEqual(["Ghee", "Cheeni"]);
  });
});

describe("each product's own settings (decision 18)", () => {
  const settings = (user: SignedIn, product = "sugar") => ok(user, "get_reorder_settings", { product });
  const sugarNow = { reorderLevel: 45, deliveryDays: 2 };

  it("the helper sees them, and every change shows who, when, and from what to what", async () => {
    expect(await settings(helper)).toMatchObject({ product: "Sugar", ...sugarNow, more: false, changes: [{ by: "Boss", to: sugarNow, from: null }] });
    await ok(boss, "set_reorder_level", { product: "sugar", reorderLevel: 65, deliveryDays: 3 });
    const { changes, ...now } = await settings(helper);
    const after = { reorderLevel: 65, deliveryDays: 3 };
    expect(now).toMatchObject(after);
    expect(changes).toMatchObject([{ by: "Boss", to: after, from: sugarNow }, { to: sugarNow, from: null }]);
    expect(changes[0].at).toMatch(new RegExp(`^${today()} \\d\\d:\\d\\d$`));
  });

  it("a refused or unanswered change leaves no record, and a new product has none", async () => {
    expect(await refusal(helper, "set_reorder_level", { product: "sugar", reorderLevel: 1, deliveryDays: 1 })).toMatch(/^403 Forbidden/);
    await question(boss, "set_reorder_level", { product: "sugar", reorderLevel: 1, deliveryDays: 1 });
    expect((await settings(boss)).changes).toHaveLength(1);
    await ok(boss, "save_product", { name: "Flour", unit: "bags" });
    expect(await settings(boss, "flour")).toMatchObject({ reorderLevel: 0, deliveryDays: null, changes: [] });
  });

  it("another shop that sells sugar has its own numbers", async () => {
    const bakery = await signUpAndConnect(undefined, { name: "Baker" });
    await ok(bakery, "save_product", { name: "Sugar", unit: "packets" });
    await ok(bakery, "set_reorder_level", { product: "sugar", reorderLevel: 9, deliveryDays: 7 });
    expect(await settings(bakery)).toMatchObject({ reorderLevel: 9, deliveryDays: 7, changes: [{ by: "Baker" }] });
    expect(await settings(boss)).toMatchObject({ ...sugarNow, changes: [{ by: "Boss" }] });
  });

  it("the record can't be changed or deleted, even by the Worker's own role", async () => {
    for (const sql of ["UPDATE reorder_changes SET reorder_level = 1", "DELETE FROM reorder_changes", "TRUNCATE reorder_changes", "INSERT INTO reorder_changes (org_id, product_id, reorder_level, delivery_days, changed_by, changed_at) SELECT org_id, product_id, 1, 1, 'x', '2020-01-01' FROM products"]) {
      await expect(forTenant(shared(boss.orgId), (db) => db.query(sql), { write: true }), sql).rejects.toMatchObject({ code: "42501" });
    }
  });
});

describe("the reorder form (decisions 14, 15 and 19)", () => {
  // Sugar sells 15 a day and its delivery takes 2 days (beforeEach).
  const form = async (args: Record<string, unknown> = {}) => ok(helper, "open_reorder_form", { product: "sugar", ...args });
  /** Sales on the last days, and then a count that makes the stock what the test needs. */
  const history = (sold: number[], stock: number, product = "Sugar", before = 10) =>
    forTenant(shared(boss.orgId), async (db) => {
      const add = "INSERT INTO stock_movements (org_id, product_id, kind, quantity, happened_on, entered_by) SELECT org_id, product_id, $2, $3, $4::date - $5::int, 'x' FROM products WHERE org_id = $1 AND name = $6";
      for (const [i, n] of sold.entries()) await db.query(add, [boss.orgId, "sold", -n, today(), i + 1, product]);
      await db.query(add, [boss.orgId, "count_difference", stock - before + sold.reduce((a, b) => a + b, 0), today(), 0, product]);
    }, { write: true });

  it("16 left: warns that 14 will be missed, suggests 75 − 0 = 75, and saves nothing", async () => {
    await history([14, 16, 15], 16);
    const answer = await form();
    expect(answer).toMatchObject({ stock: 16, dailySales: 15, deliveryDays: 2, days: 5, suggested: 75, supplier: "Grocer" });
    expect(answer.warning).toMatch(/about 14 packets of sales could be missed\./);
    expect(await form({ days: 7 })).toMatchObject({ suggested: 105 });
    expect((await ok(boss, "list_purchase_orders")).orders).toEqual([]);
  });

  it("ordered in time, at the reorder level of 45: 15 are left, so 60 is enough and nothing is missed", async () => {
    await history([15], 45);
    expect(await form()).toMatchObject({ suggested: 60, warning: null, why: expect.stringContaining("− 15 left when the goods arrive") });
  });

  it("warns the manager when the alert would come later than the delivery allows", async () => {
    await history([15], 60);
    const ask = async (reorderLevel: number) => (await question(boss, "set_reorder_level", { product: "sugar", reorderLevel, deliveryDays: 3 })).question;
    expect(await ask(44)).toMatch(/about 45 are sold in 3 days, so an alert at 44 can come too late/);
    expect(await ask(45)).not.toMatch(/too late/);
  });

  it("a bakery whose flour comes once a week: 3 a day × (7 + 3) = 30, and the owner changes the 3", async () => {
    await ok(boss, "save_product", { name: "Flour", unit: "bags" });
    await ok(boss, "set_reorder_level", { product: "flour", reorderLevel: 21, deliveryDays: 7 });
    await history([3], 0, "Flour", 0);
    expect(await form({ product: "flour" })).toMatchObject({ days: 10, suggested: 30, why: expect.stringContaining("7 days of delivery + 3 spare") });
    expect(await ok(helper, "get_shop_settings")).toEqual({ bufferDays: 3, isDefault: true, changes: [] });

    expect(await refusal(helper, "set_buffer_days", { bufferDays: 5 })).toMatch(/^403 Forbidden/);
    await ok(boss, "set_buffer_days", { bufferDays: 5 });
    await ok(boss, "set_buffer_days", { bufferDays: 0 });
    expect(await ok(helper, "get_shop_settings")).toMatchObject({ bufferDays: 0, isDefault: false, changes: [{ by: "Boss", bufferDays: 0 }, { by: "Boss", bufferDays: 5 }] });
    expect(await form({ product: "flour" })).toMatchObject({ days: 7, suggested: 21 });
    const other = await signUpAndConnect();
    expect(await ok(other, "get_shop_settings")).toMatchObject({ bufferDays: 3, isDefault: true }); // each shop has its own
    await expect(forTenant(shared(boss.orgId), (db) => db.query("UPDATE buffer_changes SET buffer_days = 9"), { write: true })).rejects.toMatchObject({ code: "42501" });
  });

  it("21 bags left are sold before the delivery, so the full 30 are still needed", async () => {
    await ok(boss, "save_product", { name: "Flour", unit: "bags" });
    await ok(boss, "set_reorder_level", { product: "flour", reorderLevel: 21, deliveryDays: 7 });
    await history([3], 21, "Flour", 0);
    expect(await form({ product: "flour" })).toMatchObject({ suggested: 30, warning: null });
  });

  it("takes off what is already ordered, until the order is closed", async () => {
    await history([15], 16);
    const { order } = await ok(helper, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 20 }] });
    expect(await form()).toMatchObject({ onOrder: 20, suggested: 69, warning: expect.stringMatching(/unless the goods already ordered come first/) });
    await ok(boss, "approve_purchase_order", { order, decision: "approve" });
    await ok(helper, "receive_goods", { order, items: [{ product: "sugar", quantity: 5 }] });
    expect(await form()).toMatchObject({ stock: 21, onOrder: 15, suggested: 69 });
    await ok(boss, "cancel_order_remainder", { order });
    expect(await form()).toMatchObject({ onOrder: 0, suggested: 75 });
  });

  it("without a delivery time it counts only the days, 45 − 16 = 29, and says so", async () => {
    await ok(boss, "save_product", { name: "Flour", unit: "bags" });
    await history([15], 16, "Flour", 0);
    expect(await form({ product: "flour" })).toMatchObject({ deliveryDays: null, suggested: 29, warning: null, why: expect.stringMatching(/delivery time isn't set/) });
  });

  it("suggests nothing without sales, or when there is enough, and says why", async () => {
    expect(await form()).toMatchObject({ dailySales: null, suggested: null, warning: null, why: expect.stringMatching(/no sales of this product/) });
    await history([2], 30);
    expect(await form()).toMatchObject({ suggested: null, why: expect.stringMatching(/there is enough for 5 days/) });
  });

  it("counts stock below zero as none, and says to count first", async () => {
    await history([14], -5);
    expect(await form()).toMatchObject({ stock: -5, suggested: 70, why: expect.stringMatching(/count the shelf first/), warning: expect.stringMatching(/about 28 packets/) });
  });
});

describe("requests and who decides them (decisions 7 and 9)", () => {
  it("damaged goods change nothing until the manager approves, and a rejected request stays", async () => {
    const damaged = { product: "sugar", kind: "damaged", quantity: 3, reason: "They got wet" };
    const [first, second] = [await ok(helper, "request_stock_adjustment", damaged), await ok(helper, "request_stock_adjustment", damaged)];
    expect(await sugar()).toMatchObject({ stock: 10, pending: -6 });
    await ok(boss, "decide_stock_request", { request: first.request, decision: "approve" });
    await ok(boss, "decide_stock_request", { request: second.request, decision: "reject" });
    expect(await sugar()).toMatchObject({ stock: 7, pending: 0 });
    expect((await entries())[0]).toMatchObject({ kind: "damaged", change: -3, enteredBy: "Helper", reason: "They got wet" });
    expect((await ok(boss, "list_stock_requests", { status: "rejected" })).requests).toMatchObject([{ request: second.request, decidedBy: "Boss" }]);
    expect(await refusal(boss, "decide_stock_request", { request: first.request, decision: "approve" })).toMatch(/already approved/);
  });

  it("the helper can't do any of the manager's work, and is refused before being asked", async () => {
    const { request } = await ok(helper, "request_stock_adjustment", { product: "sugar", kind: "damaged", quantity: 3, reason: "Wet" });
    const { order } = await ok(helper, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 30 }] });
    const managers: [string, Record<string, unknown>][] = [
      ["decide_stock_request", { request, decision: "approve" }],
      ["approve_purchase_order", { order, decision: "approve" }],
      ["set_reorder_level", { product: "sugar", reorderLevel: 1, deliveryDays: 1 }],
      ["save_product", { name: "New", unit: "packets" }],
      ["save_supplier", { name: "New", phone: "0300 1234567" }],
    ];
    for (const [tool, args] of managers) {
      const answer = await callOnce(helper, tool, args);
      expect(answer.content[0].text, tool).toMatch(/^403 Forbidden/);
      expect(answer.structuredContent, tool).toBeUndefined();
    }
  });
});

describe("the order card (decision 16)", () => {
  const write = async () => (await ok(helper, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 60 }] })).order as number;
  const card = (user: SignedIn, order: number) => ok(user, "get_purchase_order", { order });
  const inTwoDays = new Date(Date.parse(today()) + 2 * 86_400_000).toISOString().slice(0, 10);

  it("shows what the manager needs, and only the manager can decide", async () => {
    await ok(helper, "record_daily_sales", sales(4));
    const order = await write();
    expect(await card(boss, order)).toMatchObject({
      status: "waiting", supplier: "Grocer", createdBy: "Helper", orderedOn: today(), likelyOn: inTwoDays, canDecide: true,
      items: [{ product: "Sugar", quantity: 60, stock: 6, reorderLevel: 45, dailySales: 4 }],
      history: [{ event: "written", by: "Helper", at: today() }],
    });
    expect((await card(helper, order)).canDecide).toBe(false);
    expect(await refusal(helper, "approve_purchase_order", { order, decision: "approve" })).toMatch(/403/);
  });

  it("the first tap only asks, with the supplier and the quantity; the second call approves", async () => {
    const order = await write();
    const args = { order, decision: "approve", expectedOn: inTwoDays };
    const asked = await question(boss, "approve_purchase_order", args);
    expect(asked.question).toMatch(/^Do you really want to approve this order\?/);
    expect(asked.question).toContain('"Grocer"');
    expect(asked.question).toContain('60 packets of "Sugar"');
    expect((await card(boss, order)).status).toBe("waiting");
    await callOnce(boss, "approve_purchase_order", { ...args, confirmationToken: asked.token });
    expect(await card(boss, order)).toMatchObject({ status: "approved", expectedOn: inTwoDays, likelyOn: null, canDecide: false, history: [{ event: "written" }, { event: "approved", by: "Boss", at: expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d$/) }] });
  });

  it("a double tap on the confirmation approves once", async () => {
    const order = await write();
    const args = { order, decision: "approve" };
    const { token } = await question(boss, "approve_purchase_order", args);
    const both = await Promise.all([1, 2].map(() => callOnce(boss, "approve_purchase_order", { ...args, confirmationToken: token })));
    expect(both.filter((a) => !a.isError)).toHaveLength(1);
    expect((await card(boss, order)).history.map((e: { event: string }) => e.event)).toEqual(["written", "approved"]);
  });

  it("the history has each delivery and the cancelled rest, with names", async () => {
    const order = await write();
    await ok(boss, "approve_purchase_order", { order, decision: "approve" });
    await ok(helper, "receive_goods", { order, items: [{ product: "sugar", quantity: 50 }] });
    await ok(helper, "receive_goods", { order, items: [{ product: "sugar", quantity: 8 }] });
    await ok(boss, "cancel_order_remainder", { order });
    expect((await card(boss, order)).history.map((e: { event: string; by: string; goods: { quantity: number }[] }) => [e.event, e.by, ...e.goods.map((g) => g.quantity)])).toEqual([
      ["written", "Helper"], ["approved", "Boss"], ["received", "Helper", 50], ["received", "Helper", 8], ["closed", "Boss"],
    ]);
  });
});

describe("the week's dashboard (decision 17)", () => {
  const week = () => ok(boss, "show_week_dashboard");
  /** One entry, some days ago. */
  const entry = (kind: string, quantity: number, daysAgo: number) =>
    forTenant(shared(boss.orgId), (db) => db.query("INSERT INTO stock_movements (org_id, product_id, kind, quantity, happened_on, entered_by) SELECT org_id, product_id, $2, $3, $4::date - $5::int, 'x' FROM products WHERE org_id = $1", [boss.orgId, kind, quantity, today(), daysAgo]), { write: true });

  it("counts today and the 6 days before it, and compares with the 7 before those", async () => {
    await entry("received", 200, 20); // the stock: 10 + 200 - 100 - 90 - 7 = 13
    for (const [sold, daysAgo] of [[60, 0], [40, 6], [90, 7], [0.5, 13], [6.5, 14]]) await entry("sold", -sold, daysAgo);
    const { sales: s, goods, from, to } = await week();
    expect([from, to]).toEqual([new Date(Date.parse(today()) - 6 * 86_400_000).toISOString().slice(0, 10), today()]);
    expect(s).toEqual({ daysRecorded: 2, daysRecordedBefore: 2, more: 0, products: [{ product: "Sugar", unit: "packets", quantity: 100, before: 90.5, stock: 13, daysLeft: 0 }] });
    expect(goods.received).toEqual([]); // 20 days ago isn't this week
  });

  it("damage counts when it is approved, and waits in its own list until then", async () => {
    const { request } = await ok(helper, "request_stock_adjustment", { product: "sugar", kind: "damaged", quantity: 2, reason: "Wet" });
    expect((await week()).goods).toMatchObject({ damaged: [], pending: [{ request, change: -2, requestedBy: "Helper" }] });
    await ok(boss, "decide_stock_request", { request, decision: "approve" });
    expect((await week()).goods).toMatchObject({ damaged: [{ product: "Sugar", quantity: 2 }], pending: [] });
  });

  it("28 of 60 came and the day has passed: the order is late, and stands above one that waits", async () => {
    const order = async (quantity: number) => (await ok(helper, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity }] })).order as number;
    const waiting = await order(5);
    const late = await order(60);
    await ok(boss, "approve_purchase_order", { order: late, decision: "approve", expectedOn: today() });
    await ok(helper, "receive_goods", { order: late, items: [{ product: "sugar", quantity: 28 }] });
    expect((await week()).orders.counts).toEqual({ waiting: 1, approved: 0, partiallyReceived: 1, late: 0 }); // due today isn't late yet
    await forTenant(shared(boss.orgId), (db) => db.query("UPDATE purchase_orders SET expected_on = expected_on - 1 WHERE org_id = $1 AND order_number = $2", [boss.orgId, late]), { write: true });
    const { orders, goods, low } = await week();
    expect(orders.counts).toEqual({ waiting: 1, approved: 0, partiallyReceived: 1, late: 1 });
    expect(orders.open).toMatchObject([{ order: late, late: true, items: [{ quantity: 60, received: 28, stillToCome: 32 }] }, { order: waiting, late: false, status: "waiting" }]);
    expect(goods.received).toEqual([{ product: "Sugar", unit: "packets", quantity: 28, supplier: "Grocer" }]);
    expect(low).toMatchObject({ counts: { low: 1 }, products: [{ product: "Sugar", stock: 38 }] });
  });

  it("says that it knows no prices, and that nothing was recorded", async () => {
    const answer = await callTool(boss, "show_week_dashboard");
    expect(answer.content[0].text).toMatch(/no prices, so it can't say anything about revenue or profit/);
    expect(answer.structuredContent.sales).toEqual({ daysRecorded: 0, daysRecordedBefore: 0, products: [], more: 0 });
  });
});

describe("an order, from the helper's request to the delivery", () => {
  const order30 = { supplier: "grocer", items: [{ product: "sugar", quantity: 30 }] };

  const sugarLine = async (order: number) => {
    const { status, items } = await ok(boss, "get_purchase_order", { order });
    return { status, ...items[0] };
  };
  const approved = async () => {
    const { order } = await ok(helper, "create_purchase_order", order30);
    await ok(boss, "approve_purchase_order", { order, decision: "approve", expectedOn: today() });
    return order as number;
  };
  const came = (order: number, quantity: number) => ({ order, items: [{ product: "sugar", quantity }] });

  it("waits for approval, and is complete when everything comes at once", async () => {
    const { order, status } = await ok(helper, "create_purchase_order", order30);
    expect(status).toBe("waiting");
    expect(await refusal(helper, "receive_goods", { order })).toMatch(/is waiting/);
    await ok(boss, "approve_purchase_order", { order, decision: "approve" });
    await ok(helper, "receive_goods", { order }); // no items: all that was still to come
    expect(await ok(boss, "get_purchase_order", { order })).toMatchObject({ status: "received", createdBy: "Helper", decidedBy: "Boss", receivedOn: today() });
    expect(await refusal(helper, "receive_goods", { order })).toMatch(/is received/); // not twice
    expect((await sugar()).stock).toBe(40);
  });

  it("28 of 30 come: the stock gets 28, 2 stay open, and they arrive on the same order (decision 12)", async () => {
    const order = await approved();
    expect((await question(helper, "receive_goods", came(order, 28))).question).toContain('2 of 30 "Sugar" are then still to come.');
    const first = await ok(helper, "receive_goods", came(order, 28));
    expect(first.order).toEqual({ number: order, status: "partially_received", stillToCome: [{ product: "Sugar", unit: "packets", quantity: 2 }] });
    expect((await sugar()).stock).toBe(38);
    expect(await sugarLine(order)).toMatchObject({ status: "partially_received", quantity: 30, received: 28, stillToCome: 2, cancelled: 0 });
    expect((await ok(boss, "list_purchase_orders", { status: "partially_received" })).orders).toHaveLength(1);

    // The same delivery told twice is asked about.
    expect((await question(helper, "receive_goods", { order })).question).toContain('28 of "Sugar" came before. Is this a new delivery?');
    await ok(helper, "receive_goods", { order });
    expect((await sugar()).stock).toBe(40);
    expect(await sugarLine(order)).toMatchObject({ status: "received", received: 30, stillToCome: 0 });
  });

  it("the manager, and only the manager, cancels the 2 that won't come", async () => {
    const order = await approved();
    await ok(helper, "receive_goods", came(order, 28));
    const byHelper = await callOnce(helper, "cancel_order_remainder", { order });
    expect(byHelper.content[0].text).toMatch(/^403 Forbidden/);
    expect((await ok(boss, "cancel_order_remainder", { order })).closedBy).toBe("Boss");
    expect(await sugarLine(order)).toMatchObject({ status: "closed", received: 28, stillToCome: 0, cancelled: 2 });
    expect((await sugar()).stock).toBe(38); // what came stays
    expect(await refusal(helper, "receive_goods", came(order, 2))).toMatch(/is closed/);
    expect(await refusal(boss, "cancel_order_remainder", { order })).toMatch(/nothing is still to come/);
  });

  it("more than was ordered is saved as it came, with a warning", async () => {
    const order = await approved();
    expect((await question(helper, "receive_goods", came(order, 32))).question).toContain('2 more of "Sugar" than was still to come');
    await ok(helper, "receive_goods", came(order, 32));
    expect((await sugar()).stock).toBe(42);
    expect(await sugarLine(order)).toMatchObject({ status: "received", received: 32, stillToCome: 0 });
  });

  it("an order of two products stays open until both have come", async () => {
    await ok(boss, "save_product", { name: "Oil", unit: "bottles" });
    const { order } = await ok(helper, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 30 }, { product: "oil", quantity: 5 }] });
    await ok(boss, "approve_purchase_order", { order, decision: "approve" });
    expect((await ok(helper, "receive_goods", came(order, 30))).order.stillToCome).toMatchObject([{ product: "Oil", quantity: 5 }]);
    expect((await ok(helper, "receive_goods", { order })).entries).toMatchObject([{ product: "Oil", quantity: 5 }]);
    expect((await ok(boss, "get_purchase_order", { order })).status).toBe("received");
  });

  it("a rejected order can't be approved or received", async () => {
    const { order } = await ok(helper, "create_purchase_order", order30);
    await ok(boss, "approve_purchase_order", { order, decision: "reject" });
    expect(await refusal(boss, "approve_purchase_order", { order, decision: "approve" })).toMatch(/already rejected/);
    expect(await refusal(helper, "receive_goods", { order })).toMatch(/is rejected/);
  });

  it("gives two orders written at the same moment their own numbers", async () => {
    await ok(boss, "save_product", { name: "Oil", unit: "bottles" });
    const both = await Promise.all([ok(helper, "create_purchase_order", order30), ok(boss, "create_purchase_order", { supplier: "grocer", items: [{ product: "oil", quantity: 5 }] })]);
    expect(both.map((o) => o.order).sort()).toEqual([1, 2]);
  });
});

// Evaluation prompt 4, 2 January 2027: the model wrote a second order for sugar
// and mentioned the first one afterwards. Now the server asks, not the model.
describe("the goods are already in an open order (decision 20)", () => {
  const more = { supplier: "grocer", items: [{ product: "sugar", quantity: 30 }] };
  const count = async () => ((await ok(boss, "list_purchase_orders")).orders as unknown[]).length;
  const first = async () => (await ok(helper, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 60 }] })).order as number;

  it("the first order needs no yes: a manager decides on it anyway", async () => {
    expect((await callOnce(helper, "create_purchase_order", more)).structuredContent).toMatchObject({ order: 1, status: "waiting" });
  });

  it("shows how many are ordered and how far that order is, and writes nothing before the yes", async () => {
    const order = await first();
    const asked = await question(helper, "create_purchase_order", more);
    expect(asked.question).toContain(`- 60 packets of "Sugar" in order ${order} to "Grocer": waiting for approval`);
    expect(asked.question).toMatch(/still want to write a new order to "Grocer"\?\n- 30 packets of "Sugar"/);
    expect(await count()).toBe(1);
    await ok(helper, "create_purchase_order", more); // and it isn't forbidden
    expect(await count()).toBe(2);
  });

  it("says when the goods should come, that they are late, and only what is still to come", async () => {
    const order = await first();
    await ok(boss, "approve_purchase_order", { order, decision: "approve", expectedOn: today() });
    expect((await question(helper, "create_purchase_order", more)).question).toContain(`in order ${order} to "Grocer": expected ${today()}\n`);
    await ok(helper, "receive_goods", { order, items: [{ product: "sugar", quantity: 28 }] });
    await forTenant(shared(boss.orgId), (db) => db.query("UPDATE purchase_orders SET expected_on = expected_on - 1 WHERE org_id = $1", [boss.orgId]), { write: true });
    expect((await question(helper, "create_purchase_order", more)).question).toMatch(/- 32 packets of "Sugar" in order \d+ to "Grocer": expected [\d-]+, LATE/);
  });

  it("doesn't ask once the goods have come, or the order was rejected", async () => {
    await ok(boss, "approve_purchase_order", { order: await first(), decision: "reject" });
    const second = (await callOnce(helper, "create_purchase_order", more)).structuredContent;
    expect(second.status).toBe("waiting");
    await ok(boss, "approve_purchase_order", { order: second.order, decision: "approve" });
    await ok(helper, "receive_goods", { order: second.order });
    expect((await callOnce(helper, "create_purchase_order", more)).structuredContent.status).toBe("waiting");
  });

  it("tells the manager too, before they approve the second one, and not about the order itself", async () => {
    const one = await first();
    expect((await question(boss, "approve_purchase_order", { order: one, decision: "approve" })).question).not.toContain("ALSO");
    const two = (await ok(helper, "create_purchase_order", more)).order as number;
    const { question: text } = await question(boss, "approve_purchase_order", { order: two, decision: "approve" });
    expect(text).toContain(`ALSO in another open order, so this comes on top:\n- 60 packets of "Sugar" in order ${one}`);
    expect(text).not.toContain(`in order ${two} `);
  });

  it("two people order the same goods at the same moment: never two without a yes", async () => {
    const answers = await Promise.all([callOnce(helper, "create_purchase_order", more), callOnce(boss, "create_purchase_order", more)]);
    expect(answers.filter((a) => a.structuredContent?.order !== undefined)).toHaveLength(1);
    expect(await count()).toBe(1);
  });
});
