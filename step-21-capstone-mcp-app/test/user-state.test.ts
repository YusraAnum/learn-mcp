// What each user's Durable Object keeps: the rate limit and the confirmations
// that were used. First on its own, then the limit through the real /mcp server.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userState } from "../src/state";
import { WRITES_PER_MINUTE } from "../src/state/user-state";
import { callOnce } from "./helpers/companies";
import { signUpAndConnect } from "./helpers/mcp-client";

let nextUser = 0;
/** A fresh object that no other test has used. */
const freshState = () => userState({ orgId: "unitOrg", userId: `user${++nextUser}` });
/** Moves an object's saved times into the past, as if the user had waited. */
const age = (state: ReturnType<typeof userState>, ms: number) =>
  runInDurableObject(state, (_, ctx) => {
    const writes = ctx.storage.kv.get<number[]>("writes");
    if (writes) ctx.storage.kv.put("writes", writes.map((time) => time - ms));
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

describe("the alarm", () => {
  it("forgets writes and used confirmations once they no longer count, and leaves nothing stored", async () => {
    const state = freshState();
    await state.takeWrite();
    expect(await state.useConfirmation("once", Date.now() + 50)).toBe(true);
    expect(await state.useConfirmation("once", Date.now() + 50)).toBe(false);
    await age(state, 60_000);
    await new Promise((done) => setTimeout(done, 60));
    await runDurableObjectAlarm(state);
    expect(await stored(state)).toEqual([]);
    expect(await runInDurableObject(state, (_, ctx) => ctx.storage.getAlarm())).toBeNull();
  });

  it("keeps a used confirmation until its seal has expired", async () => {
    const state = freshState();
    await state.useConfirmation("still-open", Date.now() + 300_000);
    await runDurableObjectAlarm(state);
    expect(await state.useConfirmation("still-open", Date.now() + 300_000)).toBe(false);
  });
});

describe("through the server", () => {
  it("refuses the change after 20 in a minute, still reads, and lets a colleague's own count alone", async () => {
    const alice = await signUpAndConnect();
    for (let i = 0; i < WRITES_PER_MINUTE; i++) await userState(alice).takeWrite();
    const refused = await callOnce(alice, "invite_member", { email: "late@example.test" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/second/);
    expect((await callOnce(alice, "whoami")).isError).toBeFalsy();
    const other = { orgId: alice.orgId, userId: "a-colleague" };
    expect((await userState(other).takeWrite()).allowed).toBe(true);
    expect((await userState({ orgId: "another-company", userId: alice.userId }).takeWrite()).allowed).toBe(true); // same person, another company
  });
});
