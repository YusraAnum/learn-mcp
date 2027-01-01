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
  await ok(boss, "set_reorder_level", { product: "sugar", dailySales: 15, deliveryDays: 2, safetyStock: 15 });
  for (const user of [boss, helper]) await runInDurableObject(userState(user), (_, state) => void state.storage.kv.delete("writes"));
});

async function ok(user: SignedIn, tool: string, args: Record<string, unknown> = {}) {
  const answer = await callTool(user, tool, args);
  expect(answer.isError, answer.content[0].text).toBeFalsy();
  return answer.structuredContent;
}
const question = async (user: SignedIn, tool: string, args: Record<string, unknown>): Promise<{ question: string; token: string }> => (await callOnce(user, tool, args)).structuredContent.confirmation;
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

describe("what is running out (decision 4)", () => {
  it("is low at the reorder level, 15 × 2 + 15 = 45, and not above it", async () => {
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

describe("the reorder form (decisions 14 and 15)", () => {
  // Sugar sells 15 a day, its delivery takes 2 days, and its safety stock is 15 (beforeEach).
  const form = async (args: Record<string, unknown> = {}) => ok(helper, "open_reorder_form", { product: "sugar", ...args });
  /** Sales on the last days, and then a count that makes the stock what the test needs. */
  const history = (sold: number[], stock: number, product = "Sugar", before = 10) =>
    forTenant(shared(boss.orgId), async (db) => {
      const add = "INSERT INTO stock_movements (org_id, product_id, kind, quantity, happened_on, entered_by) SELECT org_id, product_id, $2, $3, $4::date - $5::int, 'x' FROM products WHERE org_id = $1 AND name = $6";
      for (const [i, n] of sold.entries()) await db.query(add, [boss.orgId, "sold", -n, today(), i + 1, product]);
      await db.query(add, [boss.orgId, "count_difference", stock - before + sold.reduce((a, b) => a + b, 0), today(), 0, product]);
    }, { write: true });

  it("16 left: warns that 14 will be missed, suggests 45 + 15 − 0 = 60, and saves nothing", async () => {
    await history([14, 16, 15], 16);
    const answer = await form();
    expect(answer).toMatchObject({ stock: 16, dailySales: 15, deliveryDays: 2, safetyStock: 15, days: 3, suggested: 60, supplier: "Grocer" });
    expect(answer.warning).toMatch(/about 14 packets of sales could be missed\./);
    expect(await form({ days: 7 })).toMatchObject({ suggested: 120 });
    expect((await ok(boss, "list_purchase_orders")).orders).toEqual([]);
  });

  it("ordered in time, at the reorder level of 45: 15 are left, so 45 is enough and nothing is missed", async () => {
    await history([15], 45);
    expect(await form()).toMatchObject({ suggested: 45, warning: null, why: expect.stringContaining("− 15 left when the goods arrive") });
  });

  it("takes off what is already ordered, until the order is closed", async () => {
    await history([15], 16);
    const { order } = await ok(helper, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 20 }] });
    expect(await form()).toMatchObject({ onOrder: 20, suggested: 54, warning: expect.stringMatching(/unless the goods already ordered come first/) });
    await ok(boss, "approve_purchase_order", { order, decision: "approve" });
    await ok(helper, "receive_goods", { order, items: [{ product: "sugar", quantity: 5 }] });
    expect(await form()).toMatchObject({ stock: 21, onOrder: 15, suggested: 54 });
    await ok(boss, "cancel_order_remainder", { order });
    expect(await form()).toMatchObject({ onOrder: 0, suggested: 60 });
  });

  it("without a delivery time it counts only the days, 45 − 16 = 29, and says so", async () => {
    await ok(boss, "save_product", { name: "Flour", unit: "bags" });
    await history([15], 16, "Flour", 0);
    expect(await form({ product: "flour" })).toMatchObject({ deliveryDays: null, safetyStock: null, suggested: 29, warning: null, why: expect.stringMatching(/delivery time isn't set/) });
  });

  it("suggests nothing without sales, or when there is enough, and says why", async () => {
    expect(await form()).toMatchObject({ dailySales: null, suggested: null, warning: null, why: expect.stringMatching(/no sales of this product/) });
    await history([2], 30);
    expect(await form()).toMatchObject({ suggested: null, why: expect.stringMatching(/there is enough for 3 days/) });
  });

  it("counts stock below zero as none, and says to count first", async () => {
    await history([14], -5);
    expect(await form()).toMatchObject({ stock: -5, suggested: 57, why: expect.stringMatching(/count the shelf first/), warning: expect.stringMatching(/about 28 packets/) });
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
      ["set_reorder_level", { product: "sugar", dailySales: 1, deliveryDays: 1, safetyStock: 1 }],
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
    const both = await Promise.all([ok(helper, "create_purchase_order", order30), ok(boss, "create_purchase_order", order30)]);
    expect(both.map((o) => o.order).sort()).toEqual([1, 2]);
  });
});
