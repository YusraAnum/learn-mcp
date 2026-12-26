// Bulk imports: the tool, the queue consumer, the dead-letter queue and the
// status. Most tests hand messages to the consumer themselves, to decide when
// and how often each arrives; the first one goes through a real local queue.
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedCompany } from "../scripts/seed-my-company";
import { forTenant } from "../src/db";
import { GAVE_UP } from "../src/imports/consumer";
import { importStatus } from "../src/tools/import-status";
import { callTool, ownerClient, shared } from "./helpers/companies";
import { csvOf, DEAD_LETTERS, deliver, heldImport } from "./helpers/imports";
import { signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

const testEnv = env as unknown as { AUTH_DB: D1Database; ORDER_IMPORTS: Queue };
let alice: SignedIn;
let customer: string;

const good = (n: number) => `2025-03-${String((n % 28) + 1).padStart(2, "0")},${customer},Espresso Blend 1kg,${(n % 9) + 1},12.50`;
const goodRows = (count: number) => Array.from({ length: count }, (_, n) => good(n));
const status = async (user: SignedIn, importId?: string) => (await callTool(user, "get_import_status", importId ? { importId } : {})).structuredContent;
const importedOrders = (importId: string) =>
  forTenant(shared(alice.orgId), (db) =>
    db.query<{ row: number; number: string; date: string; quantity: number; price: number }>(
      `SELECT o.import_row AS row, o.order_number AS number, o.order_date::text AS date, i.quantity, i.unit_price::float8 AS price
       FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id WHERE o.import_id = $1 ORDER BY 1`,
      [importId],
    ),
  );
const setRole = (user: SignedIn, role: string) => testEnv.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ?').bind(role, user.userId).run();

beforeAll(async () => {
  alice = await signUpAndConnect();
  const owner = await ownerClient();
  try {
    await seedCompany(owner, alice.orgId);
  } finally {
    await owner.end();
  }
  customer = (await callTool(alice, "list_orders", { limit: 1 })).structuredContent.orders[0].customerEmail;
});

describe("from the tool to the orders, through a real local queue", () => {
  it("answers at once, then saves the good rows and reports the bad ones", async () => {
    const csv = csvOf([...goodRows(60), `2025-13-01,${customer},Espresso Blend 1kg,1,12.50`, "2025-03-01,nobody@nowhere.example,Unicorn Milk,1,12.50"]);
    const started = await callTool(alice, "bulk_import_orders", { csv });
    expect(started.isError).toBeFalsy();
    const { importId, totalRows, alreadyStarted } = started.structuredContent;
    expect({ totalRows, alreadyStarted }).toEqual({ totalRows: 62, alreadyStarted: false });

    await vi.waitUntil(async () => (await status(alice, importId)).finished, { timeout: 25_000, interval: 500 });
    expect(await status(alice)).toMatchObject({ importId, state: "finished", rowsDone: 60, rowsFailed: 2, rowsWaiting: 0 });
    const text = (await callTool(alice, "get_import_status", { importId })).content[0].text;
    expect(text).toMatch(/Row 62: order_date "2025-13-01"/);
    expect(text).toMatch(/Row 63: .*nobody@nowhere\.example.*Unicorn Milk/);

    // The price in the file is kept, and the usual tools see the orders.
    expect((await importedOrders(importId))[0]).toMatchObject({ row: 2, date: "2025-03-01", quantity: 1, price: 12.5 });
    const listed = (await callTool(alice, "list_orders", { from: "2025-03-01", to: "2025-03-31" })).structuredContent;
    expect(listed.orders.some((o: { orderNumber: string }) => o.orderNumber.startsWith("IMP-"))).toBe(true);

    // The same file again starts nothing, even twice at once.
    const again = await Promise.all([1, 2].map(() => callTool(alice, "bulk_import_orders", { csv })));
    for (const repeat of again) expect(repeat.structuredContent).toEqual({ importId, totalRows: 62, alreadyStarted: true });
  });

  it("refuses a bad file before recording anything", async () => {
    const before = await status(alice);
    const refused = await callTool(alice, "bulk_import_orders", { csv: "name,price\nTea,1" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/order_date,customer_email,product,quantity,unit_price/);
    expect((await status(alice)).importId).toBe(before.importId);
  });

  it("two identical new files at the same moment make one import", async () => {
    const csv = csvOf([good(3), good(4)]);
    const answers = await Promise.all([1, 2, 3].map(() => callTool(alice, "bulk_import_orders", { csv })));
    expect(new Set(answers.map((a) => a.structuredContent.importId)).size).toBe(1);
    expect(answers.filter((a) => !a.structuredContent.alreadyStarted)).toHaveLength(1);
  });

  it("says so when the queue can't be reached, and a message that got through anyway writes nothing", async () => {
    let sent: unknown[] = [];
    const spy = vi.spyOn(testEnv.ORDER_IMPORTS, "sendBatch").mockImplementation(async (messages) => {
      sent = [...messages].map((m) => m.body);
      throw new Error("queue down");
    });
    const csv = csvOf([good(5), good(6), good(7)]);
    try {
      const failed = await callTool(alice, "bulk_import_orders", { csv });
      expect(sent, "the spy must be the binding the Worker uses").toHaveLength(1);
      expect(failed.isError).toBe(true);
      expect(failed.content[0].text).toMatch(/Nothing was imported.*try the same file again/);
    } finally {
      spy.mockRestore();
    }
    const { importId, state } = await status(alice);
    expect(state).toBe("refused");
    expect(await deliver(sent)).toEqual([{ done: "ack" }]);
    expect(await importedOrders(importId)).toEqual([]);
    // The same file is not blocked by the attempt that failed.
    expect((await callTool(alice, "bulk_import_orders", { csv })).structuredContent.alreadyStarted).toBe(false);
  });
});

describe("a message can arrive more than once", () => {
  it("twice in a row, or four times at the same moment, saves each row once", async () => {
    const { importId, messages } = await heldImport(shared(alice.orgId), alice, csvOf([...goodRows(50), ...goodRows(10), "bad"]));
    expect(messages).toHaveLength(2);
    const copies = await Promise.all([deliver(messages), deliver(messages), deliver([messages[1]]), deliver([messages[0]])]);
    // They take turns, so a copy finds its rows done. None collides and has to be tried again.
    expect(copies.flat().map((c) => c.done)).toEqual(Array(6).fill("ack"));
    await deliver(messages);
    expect(await importedOrders(importId)).toHaveLength(60);
    expect(await status(alice, importId)).toMatchObject({ state: "finished", rowsDone: 60, rowsFailed: 1 });
  });

  it("counts what is still waiting", async () => {
    const { importId, messages } = await heldImport(shared(alice.orgId), alice, csvOf(goodRows(60)));
    expect(await status(alice, importId)).toMatchObject({ state: "running", finished: false, rowsDone: 0, rowsWaiting: 60 });
    await deliver([messages[1]]); // in any order
    expect(await status(alice, importId)).toMatchObject({ state: "running", rowsDone: 10, rowsWaiting: 50 });
  });
});

describe("what is tried again, and what is not", () => {
  it("an unreachable database is tried again later, and the other messages still go through", async () => {
    const { importId, messages } = await heldImport(shared(alice.orgId), alice, csvOf(goodRows(60)));
    // The first message's rows can't be saved: a lock held by another connection outlasts the statement's 3 seconds.
    const other = await heldImport(shared(alice.orgId), alice, csvOf([good(1)]));
    const blocker = await ownerClient();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT set_config('app.tenant_id', $1, true)", [alice.orgId]);
      await blocker.query("SELECT 1 FROM imports WHERE import_id = $1 FOR UPDATE", [importId]);
      expect(await deliver([messages[0], other.messages[0]], undefined, 3)).toEqual([{ done: "retry", delaySeconds: 120 }, { done: "ack" }]);
      await blocker.query("ROLLBACK");
    } finally {
      await blocker.end();
    }
    expect(await status(alice, other.importId)).toMatchObject({ state: "finished", rowsDone: 1 });
    expect(await status(alice, importId)).toMatchObject({ rowsDone: 0, rowsFailed: 0 }); // nothing half-written
    expect(await deliver(messages)).toEqual([{ done: "ack" }, { done: "ack" }]);
    expect(await status(alice, importId)).toMatchObject({ state: "finished", rowsDone: 60 });
  });

  it("a row with characters the database refuses fails alone, and doesn't take the good rows with it", async () => {
    const control = "\u0001".repeat(60); // each becomes six characters when it is written out in a reason
    const { importId, messages } = await heldImport(shared(alice.orgId), alice, csvOf([good(1), `2025-03-01,${customer},Bad\u0000Name,1,1.00`, [control, control, control, control, control].join(","), good(2)]));
    expect(await deliver(messages)).toEqual([{ done: "ack" }]);
    expect(await status(alice, importId)).toMatchObject({ state: "finished", rowsDone: 2, rowsFailed: 2 });
  });

  it("a message that isn't ours is dropped, not tried forever", async () => {
    const { messages } = await heldImport(shared(alice.orgId), alice, csvOf([good(1)]));
    const { tenant: _, ...noEnvelope } = messages[0];
    for (const body of [null, "hello", {}, noEnvelope, { ...messages[0], extra: 1 }]) {
      expect(await deliver([body]), JSON.stringify(body)).toEqual([{ done: "ack" }]);
      expect(await deliver([body], DEAD_LETTERS)).toEqual([{ done: "ack" }]);
    }
  });

  it("the dead-letter queue marks only rows that were never settled, so the import finishes", async () => {
    const { importId, messages } = await heldImport(shared(alice.orgId), alice, csvOf([...goodRows(50), ...goodRows(10)]));
    await deliver([messages[0]]);
    // The first message was saved but its ack got lost: its orders must not also be reported as failed.
    expect(await deliver(messages, DEAD_LETTERS)).toEqual([{ done: "ack" }, { done: "ack" }]);
    const result = await status(alice, importId);
    expect(result).toMatchObject({ state: "finished", rowsDone: 50, rowsFailed: 10 });
    expect(result.failures).toEqual([{ reason: GAVE_UP, count: 10, rows: [52, 53, 54, 55, 56, 57, 58, 59, 60, 61] }]);
    // And a late copy doesn't save a row that was already reported as failed.
    await deliver(messages);
    expect(await importedOrders(importId)).toHaveLength(50);
  });
});

describe("the right to import is checked again for every message", () => {
  for (const [what, leave, reason] of [
    ["removed", (user: SignedIn) => testEnv.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(user.userId).run(), /no longer a member/],
    ["demoted", (user: SignedIn) => setRole(user, "member"), /no longer an admin/],
  ] as const) {
    it(`someone ${what} half way: the first rows stay, the rest is refused, and says why`, async () => {
      const user = await signUpAndConnect();
      const owner = await ownerClient();
      try {
        await seedCompany(owner, user.orgId);
      } finally {
        await owner.end();
      }
      const { importId, messages } = await heldImport(shared(user.orgId), user, csvOf(goodRows(120)));
      expect(messages).toHaveLength(3);
      await deliver([messages[0]]);
      await leave(user);
      expect(await deliver([messages[1], messages[2]])).toEqual([{ done: "ack" }, { done: "ack" }]);

      const read = () =>
        forTenant(shared(user.orgId), async (db) => ({
          orders: (await db.query("SELECT 1 FROM orders WHERE import_id = $1", [importId])).length,
          reason: (await db.query<{ r: string | null }>("SELECT refused_reason AS r FROM imports WHERE import_id = $1", [importId]))[0].r,
        }));
      expect(await read()).toEqual({ orders: 50, reason: expect.stringMatching(reason) });

      // Back in the company: the refused import stays refused, and the late and dead letters write nothing.
      if (what === "demoted") {
        await setRole(user, "admin");
        await deliver(messages);
        await deliver(messages, DEAD_LETTERS);
        expect((await read()).orders).toBe(50);
        expect(await status(user, importId)).toMatchObject({ state: "refused", finished: true, rowsDone: 50, rowsFailed: 0, rowsNotImported: 70 });
      }
    });
  }

  it("a second copy of finished work doesn't turn a finished import into a refused one", async () => {
    const user = await signUpAndConnect();
    const { importId, messages } = await heldImport(shared(user.orgId), user, csvOf(["bad row"]));
    await deliver(messages);
    await setRole(user, "member");
    await deliver(messages);
    expect(await status(user, importId)).toMatchObject({ state: "finished", rowsFailed: 1 });
  });

  it("a member can't start an import", async () => {
    const user = await signUpAndConnect();
    await setRole(user, "member");
    const refused = await callTool(user, "bulk_import_orders", { csv: csvOf([good(1)]) });
    expect(refused.content[0].text).toMatch(/^403 Forbidden: bulk_import_orders/);
    expect((await callTool(user, "get_import_status")).content[0].text).toMatch(/haven't imported anything/);
  });
});

describe("the status", () => {
  it("is only for the user who started the import, even inside the same company", async () => {
    const { importId } = await heldImport(shared(alice.orgId), alice, csvOf([good(1)]));
    const ask = (userId: string, id?: string) => forTenant(shared(alice.orgId), (db) => importStatus(db, alice.orgId, { userId, importId: id }));
    expect((await ask(alice.userId, importId)).importId).toBe(importId); // control
    await expect(ask("a-colleague", importId)).rejects.toThrow(/no import with that ID/);
    await expect(ask("a-colleague")).rejects.toThrow(/haven't imported anything/);
  });

  it("stays small when hundreds of rows fail: grouped by reason, with the first rows and the rest counted", async () => {
    const sameMistake = Array.from({ length: 300 }, () => `2025-03-01,${customer},Unicorn Milk,1,1.00`);
    const allDifferent = Array.from({ length: 30 }, (_, n) => `2025-03-01,${customer},Espresso Blend 1kg,x${n},1.00`);
    const { importId, messages } = await heldImport(shared(alice.orgId), alice, csvOf([...sameMistake, ...allDifferent]));
    await deliver(messages);
    const answer = await callTool(alice, "get_import_status", { importId });
    const { failures, otherReasons, rowsFailed } = answer.structuredContent;
    expect(rowsFailed).toBe(330);
    expect(failures[0]).toMatchObject({ count: 300, rows: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11] });
    expect(failures).toHaveLength(10);
    expect(otherReasons).toBe(21);
    expect(answer.content[0].text).toMatch(/and 290 more.*\n[\s\S]*and 21 more reasons/);
    expect(JSON.stringify(answer).length).toBeLessThan(6_000);
  });

  it("says when an import has been waiting for more than an hour", async () => {
    const { importId } = await heldImport(shared(alice.orgId), alice, csvOf([good(1)]));
    const owner = await ownerClient();
    try {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [alice.orgId]);
      await owner.query("UPDATE imports SET created_at = now() - interval '61 minutes' WHERE import_id = $1", [importId]);
      await owner.query("COMMIT");
    } finally {
      await owner.end();
    }
    expect(await status(alice, importId)).toMatchObject({ state: "stalled", finished: false, rowsWaiting: 1 });
  });
});
