// The draft order and the rate limit: first the Durable Object on its own,
// then the same rules through the real /mcp server.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-my-company";
import { forTenant } from "../src/db";
import { userState } from "../src/state";
import { DRAFT_LIFETIME_MS, WRITES_PER_MINUTE, type Draft } from "../src/state/user-state";
import { orderFromDraft } from "../src/tools/draft-order";
import { callTool, ownerClient, shared } from "./helpers/companies";
import { rpc, signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

const BEANS = "Arabica Coffee Beans 1kg";
const SYRUP = "Vanilla Syrup 750ml";
const testEnv = env as unknown as { AUTH_DB: D1Database };

let nextUser = 0;
/** A fresh object that no other test has used. */
const freshState = () => userState({ orgId: "unitOrg", userId: `user${++nextUser}` });
const line = (product: string, quantity: number) => ({ product, quantity });
/** Moves an object's saved times into the past, as if the user had waited. */
const age = (state: ReturnType<typeof userState>, ms: number) =>
  runInDurableObject(state, (_, ctx) => {
    const writes = ctx.storage.kv.get<number[]>("writes");
    if (writes) ctx.storage.kv.put("writes", writes.map((time) => time - ms));
    const draft = ctx.storage.kv.get<Draft>("draft");
    if (draft) ctx.storage.kv.put("draft", { ...draft, updatedAt: draft.updatedAt - ms });
  });
const stored = (state: ReturnType<typeof userState>) => runInDurableObject(state, (_, ctx) => [...ctx.storage.kv.list()].map(([key]) => key));

describe("the rate limit in UserState", () => {
  it("lets exactly 20 of 50 simultaneous writes through", async () => {
    const state = freshState();
    const checks = await Promise.all(Array.from({ length: 50 }, () => state.takeWrite()));
    expect(checks.filter((c) => c.allowed)).toHaveLength(WRITES_PER_MINUTE);
    for (const check of checks) if (!check.allowed) expect(check.retryAfterSeconds).toBeGreaterThan(0), expect(check.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("counts any 60 seconds, not calendar minutes, and refused calls don't extend the wait", async () => {
    const state = freshState();
    for (let i = 0; i < 10; i++) await state.takeWrite();
    await age(state, 40_000);
    for (let i = 0; i < 10; i++) await state.takeWrite();
    const refused = await state.takeWrite();
    expect(refused.allowed).toBe(false);
    if (!refused.allowed) expect(refused.retryAfterSeconds).toBeLessThanOrEqual(20); // the first ten expire first
    await age(state, 21_000);
    const later = await Promise.all(Array.from({ length: 15 }, () => state.takeWrite()));
    expect(later.filter((c) => c.allowed)).toHaveLength(10);
  });
});

describe("the draft in UserState", () => {
  it("keeps every one of 10 simultaneous additions", async () => {
    const state = freshState();
    await Promise.all(Array.from({ length: 10 }, () => state.changeDraft({ lines: [line(BEANS, 1)], mode: "add" })));
    expect((await state.getDraft())!.lines).toEqual([line(BEANS, 10)]);
  });

  it("applies all of a change or none of it", async () => {
    const state = freshState();
    await state.changeDraft({ lines: [line(BEANS, 999)], mode: "add" });
    expect((await state.changeDraft({ lines: [line(SYRUP, 1), line(BEANS, 2)], mode: "add" })).ok).toBe(false);
    expect((await state.changeDraft({ lines: Array.from({ length: 20 }, (_, i) => line(`p${i}`, 1)), mode: "add" })).ok).toBe(false);
    expect((await state.getDraft())!.lines).toEqual([line(BEANS, 999)]);
  });

  it("clears only the version it is told to, so a late change survives", async () => {
    const state = freshState();
    const first = await state.changeDraft({ lines: [line(BEANS, 1)], mode: "add" });
    await state.changeDraft({ lines: [line(SYRUP, 1)], mode: "add" });
    expect(await state.clearDraft(first.ok ? first.draft.id : "")).toBe(false);
    expect((await state.getDraft())!.lines).toHaveLength(2);
    expect(await state.clearDraft()).toBe(true);
    expect(await state.getDraft()).toBeNull();
  });
});

describe("the alarm", () => {
  it("clears a draft left for 24 hours, and leaves nothing stored", async () => {
    const state = freshState();
    await state.takeWrite();
    await state.changeDraft({ lines: [line(BEANS, 1)], mode: "add" });
    const due = await runInDurableObject(state, (_, ctx) => ctx.storage.getAlarm());
    expect(Math.abs(due! - Date.now() - DRAFT_LIFETIME_MS)).toBeLessThan(10_000);
    await age(state, DRAFT_LIFETIME_MS);
    expect(await state.getDraft()).toBeNull(); // gone on time even before the alarm runs
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await stored(state)).toEqual([]);
    expect(await runInDurableObject(state, (_, ctx) => ctx.storage.getAlarm())).toBeNull();
  });

  it("gives a draft changed since then the rest of its 24 hours", async () => {
    const state = freshState();
    await state.changeDraft({ lines: [line(BEANS, 1)], mode: "add" });
    await age(state, 5 * 3_600_000); // changed 5 hours ago
    await runDurableObjectAlarm(state);
    expect(await state.getDraft()).not.toBeNull();
    const due = await runInDurableObject(state, (_, ctx) => ctx.storage.getAlarm());
    expect(Math.abs(due! - Date.now() - 19 * 3_600_000)).toBeLessThan(10_000);
  });
});

describe("through the server", () => {
  let alice: SignedIn;
  let customerEmail: string;
  const orders = async () => (await callTool(alice, "list_orders", { limit: 1 })).structuredContent.totalMatching as number;
  const resetLimit = () => age(userState(alice), 60_000);

  beforeAll(async () => {
    alice = await signUpAndConnect();
    const owner = await ownerClient();
    try {
      await seedCompany(owner, alice.orgId);
    } finally {
      await owner.end();
    }
    customerEmail = (await callTool(alice, "list_orders", { limit: 1 })).structuredContent.orders[0].customerEmail;
  });

  it("builds an order over several calls, and saves nothing until it is submitted", async () => {
    const before = await orders();
    expect((await callTool(alice, "view_draft")).structuredContent.empty).toBe(true);
    const first = await callTool(alice, "add_to_draft", { lines: [line(BEANS.toLowerCase(), 2)] });
    expect(first.structuredContent.lines[0].product).toBe(BEANS); // the catalog's spelling
    expect(first.structuredContent.missing).toEqual(["the customer's email"]);
    await callTool(alice, "add_to_draft", { customerEmail: customerEmail.toUpperCase(), lines: [line(BEANS, 3), line(SYRUP, 4)] });
    await callTool(alice, "add_to_draft", { lines: [line(SYRUP, 1)], mode: "set" });

    const draft = (await callTool(alice, "view_draft")).structuredContent;
    expect(draft.lines.map((l: { quantity: number }) => l.quantity)).toEqual([5, 1]);
    expect(draft.missing).toEqual([]);
    expect(await orders()).toBe(before);

    const order = (await callTool(alice, "submit_draft")).structuredContent;
    expect(order).toMatchObject({ total: draft.estimatedTotal, draftCleared: true });
    expect(order.lines).toHaveLength(2);
    expect(await orders()).toBe(before + 1);
    expect((await callTool(alice, "view_draft")).structuredContent.empty).toBe(true);
  });

  it("keeps the draft when it can't be saved, and says what is missing", async () => {
    await resetLimit();
    const before = await orders();
    expect((await callTool(alice, "submit_draft")).content[0].text).toMatch(/no draft order to submit/);
    await callTool(alice, "add_to_draft", { lines: [line(BEANS, 1)] });
    const refused = await callTool(alice, "submit_draft");
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/still needs the customer's email/);
    expect((await callTool(alice, "add_to_draft", { lines: [line("Gold Bars", 1)] })).content[0].text).toMatch(/No product named "Gold Bars".*wasn't changed/);
    // A product that left the catalog after it was added.
    await userState(alice).changeDraft({ customerEmail, lines: [line("Discontinued", 1)], mode: "add" });
    expect((await callTool(alice, "view_draft")).structuredContent.missing[0]).toMatch(/Discontinued/);
    expect((await callTool(alice, "submit_draft")).isError).toBe(true);
    expect((await callTool(alice, "view_draft")).structuredContent.lines).toHaveLength(2);
    expect((await callTool(alice, "add_to_draft", { lines: [line("Discontinued", 0)], mode: "set" })).structuredContent.missing).toEqual([]);
    expect(await orders()).toBe(before);
    expect((await callTool(alice, "clear_draft")).structuredContent).toEqual({ cleared: true });
    expect((await callTool(alice, "clear_draft")).structuredContent).toEqual({ cleared: false });
  });

  it("saves one order when the draft is submitted several times at once, or again after a lost answer", async () => {
    await resetLimit();
    const before = await orders();
    await callTool(alice, "add_to_draft", { customerEmail, lines: [line(BEANS, 1)] });
    const draft = (await userState(alice).getDraft())!;
    const answers = await Promise.all(Array.from({ length: 4 }, () => callTool(alice, "submit_draft")));
    const numbers = new Set(answers.filter((a) => !a.isError).map((a) => a.structuredContent.orderNumber));
    expect(numbers.size).toBe(1);
    expect(await orders()).toBe(before + 1);
    // The answer was lost and the draft never cleared: the same draft again.
    const again = await forTenant(shared(alice.orgId), (db) => orderFromDraft(db, { ...alice, requestId: crypto.randomUUID() }, draft), { write: true });
    expect(numbers.has(again.orderNumber)).toBe(true);
    expect(again).toMatchObject({ total: again.lines[0].amount, orderDate: new Date().toISOString().slice(0, 10) });
    expect(await orders()).toBe(before + 1);
  });

  it("lets 20 of 30 simultaneous write calls through, then refuses every write tool but no read tool", async () => {
    await resetLimit();
    const calls = await Promise.all(Array.from({ length: 30 }, () => callTool(alice, "clear_draft")));
    expect(calls.filter((c) => !c.isError)).toHaveLength(WRITES_PER_MINUTE);

    // Every tool that says it writes, whatever it is, so a new one can't forget the limit.
    const args: Record<string, Record<string, unknown>> = {
      create_order: { customerEmail, lines: [line(BEANS, 1)] },
      add_to_draft: { lines: [line(BEANS, 1)] },
      update_company_settings: { currency: "EUR" },
      update_company_playbook: { monthlySalesTarget: 5 },
      invite_member: { email: "new@example.test" },
      remove_member: { email: "new@example.test" },
      bulk_import_orders: { csv: "x" },
      start_sales_report: { year: 2025 },
      generate_sales_report: { from: "2025-01-01", to: "2025-01-31" },
      continue_or_cancel_report: { runId: crypto.randomUUID(), decision: "cancel" },
      change_plan: { plan: "pro" },
      approve_report: { runId: crypto.randomUUID() },
      add_policy_document: { documentId: "x", title: "X", text: "1. A rule." },
    };
    const { tools } = await rpc(alice.token, "tools/list");
    const writers = tools.filter((t: { annotations: { readOnlyHint: boolean } }) => !t.annotations.readOnlyHint).map((t: { name: string }) => t.name);
    expect(writers).toHaveLength(15);
    for (const name of writers) {
      const refused = await callTool(alice, name, args[name]);
      expect(refused.isError, name).toBe(true);
      expect(refused.content[0].text, name).toMatch(/Rate limit reached: you can make 20 changes a minute.*Wait \d+ seconds/);
    }
    expect((await callTool(alice, "view_draft")).isError).toBeFalsy();
    expect((await callTool(alice, "get_company_settings")).structuredContent.currency).not.toBe("EUR");
  });

  it("limits each user alone, and lets them write again after the wait", async () => {
    const other = await signUpAndConnect();
    expect((await callTool(other, "clear_draft")).isError).toBeFalsy();
    await resetLimit();
    expect((await callTool(alice, "clear_draft")).isError).toBeFalsy();
  });

  it("refuses a removed member before their draft is touched", async () => {
    const leaver = await signUpAndConnect();
    await testEnv.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(leaver.userId).run();
    await expect(callTool(leaver, "view_draft")).rejects.toThrow(/no longer a member/);
  });
});
