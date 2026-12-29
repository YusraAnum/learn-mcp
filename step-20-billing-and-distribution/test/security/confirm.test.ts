// SECURITY.md risk 4: nothing that can't be undone happens without a yes, and a
// yes counts once, for one person, one company and exactly one thing.
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedCompany } from "../../scripts/seed-my-company";
import { callOnce, callTool, ownerClient } from "../helpers/companies";
import { csvOf } from "../helpers/imports";
import { modernRpc, signUpAndConnect, type SignedIn } from "../helpers/mcp-client";
import { userState } from "../../src/state";

const { AUTH_DB } = env as unknown as { AUTH_DB: D1Database };
const FORMS = { elicitation: { form: {} } };
const settings = { currency: "EUR" };

let alice: SignedIn;
/** Another admin of Alice's company, and an admin of another one. */
let colleague: SignedIn;
let bob: SignedIn;
let customerEmail: string;

beforeAll(async () => {
  [alice, colleague, bob] = [await signUpAndConnect(), await signUpAndConnect(), await signUpAndConnect()];
  // The colleague's token names their own company. Point it at Alice's by moving
  // the membership and the company name in a token of our own making.
  await AUTH_DB.prepare('INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), alice.orgId, colleague.userId, "admin", new Date().toISOString())
    .run();
  const { auth } = await import("../../src/auth/auth");
  const claims = JSON.parse(atob(colleague.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  colleague = { ...colleague, orgId: alice.orgId, token: (await auth.api.signJWT({ body: { payload: { ...claims, org_id: alice.orgId } } })).token };
  const owner = await ownerClient();
  try {
    await seedCompany(owner, alice.orgId);
  } finally {
    await owner.end();
  }
  customerEmail = (await callTool(alice, "list_orders", { limit: 1 })).structuredContent.orders[0].customerEmail;
}, 60_000);

// These tests make more than 20 changes a minute.
beforeEach(async () => {
  const { runInDurableObject } = await import("cloudflare:test");
  for (const user of [alice, colleague, bob]) await runInDurableObject(userState(user), (_, state) => void state.storage.kv.delete("writes"));
});

const currency = async (user = alice) => (await callOnce(user, "get_company_settings")).structuredContent.currency;
const tokenFrom = (answer: { structuredContent?: { confirmation?: { token: string } } }) => answer.structuredContent!.confirmation!.token;
const ask = async (user: SignedIn, tool: string, args: Record<string, unknown>) => tokenFrom(await callOnce(user, tool, args));

describe("every tool that can't be undone asks first, and does nothing yet", () => {
  const line = { product: "Espresso Blend 1kg", quantity: 1 };
  const cases: [string, () => Record<string, unknown> | Promise<Record<string, unknown>>, RegExp][] = [
    ["create_order", () => ({ customerEmail, lines: [line] }), /Total \d+\.\d\d.*no tool can delete it/s],
    ["update_company_settings", () => settings, /currency from USD to EUR/],
    ["update_company_playbook", () => ({ signOffSteps: ["Ask Sam"] }), /replacing the 0 there now:.*"Ask Sam"/s],
    ["add_policy_document", () => ({ documentId: "credit", title: "Credit", text: "1. Thirty days." }), /Add the policy "Credit"/],
    ["bulk_import_orders", () => ({ csv: csvOf([`2025-03-01,${customerEmail},Espresso Blend 1kg,1,12.50`]) }), /Import 1 row/],
    ["invite_member", () => ({ email: "new@example.test", role: "admin" }), /Invite new@example\.test.*as admin/],
    ["remove_member", () => ({ email: colleague.email }), /They lose access on their next call/],
    ["submit_draft", async () => (await callTool(alice, "add_to_draft", { customerEmail, lines: [{ ...line, quantity: 2 }], mode: "set" }), {}), /2 × "Espresso Blend 1kg"/],
    ["clear_draft", async () => (await callTool(alice, "add_to_draft", { lines: [line] }), {}), /can't be brought back/],
    ["continue_or_cancel_report", async () => ({ runId: (await callTool(alice, "start_sales_report", { year: 2024 })).structuredContent.runId, decision: "cancel" }), /can't be resumed/],
    ["start_sales_report", () => ({ year: 2022 }), /counts as 25 of the 10,000 calls/],
    ["generate_sales_report", () => ({ from: "2021-01-01", to: "2021-12-31" }), /counts as 25 of the 10,000 calls/],
    ["approve_report", async () => ({ runId: await waitingReport() }), /Publish the sales report.*revenue \d+/],
  ];

  it.each(cases)("%s", async (tool, input, says) => {
    const args = await input();
    const before = await snapshot();
    const text = await callOnce(alice, tool, args);
    expect(text.isError).toBe(true);
    expect(text.structuredContent.confirmation.question).toMatch(says);
    const form = await modernRpc(alice.token, "tools/call", { name: tool, arguments: args }, FORMS);
    expect(form.result.resultType).toBe("input_required");
    expect(form.result.inputRequests.confirm.params.message).toMatch(says);
    expect(JSON.stringify(form.result)).not.toContain("confirmationToken"); // an app with forms gets no token
    expect(await snapshot()).toEqual(before);
  });

  it("is the full list: every tool marked destructive is in it", async () => {
    const { rpc } = await import("../helpers/mcp-client");
    const { tools } = await rpc(alice.token, "tools/list");
    const destructive = tools.filter((t: { annotations: { destructiveHint: boolean } }) => t.annotations.destructiveHint).map((t: { name: string }) => t.name);
    expect(cases.map(([tool]) => tool)).toEqual(expect.arrayContaining(destructive));
  });

  it("asks nobody about something they may not do", async () => {
    await AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ? AND "organizationId" = ?').bind("member", colleague.userId, alice.orgId).run();
    const answer = await callOnce(colleague, "remove_member", { email: alice.email });
    await AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ? AND "organizationId" = ?').bind("admin", colleague.userId, alice.orgId).run();
    expect(answer.content[0].text).toMatch(/^403/);
    expect(answer.structuredContent).toBeUndefined();
  });
});

describe("the two-call way, for apps without forms", () => {
  const refused = async (user: SignedIn, tool: string, args: Record<string, unknown>, says = /can't be used/) => {
    const answer = await callOnce(user, tool, args);
    expect(answer.isError).toBe(true);
    expect(answer.content[0].text).toMatch(says);
    expect(answer.structuredContent).toBeUndefined(); // and no fresh token to try with
  };

  it("does it once the token comes back, and never a second time", async () => {
    const token = await ask(alice, "update_company_settings", { currency: "GBP" });
    expect((await callOnce(alice, "update_company_settings", { currency: "GBP", confirmationToken: token })).isError).toBeFalsy();
    expect(await currency()).toBe("GBP");
    await callTool(alice, "update_company_settings", { currency: "USD" });
    // Everything is as it was when she said yes, so the seal fits again. It is used up.
    await refused(alice, "update_company_settings", { currency: "GBP", confirmationToken: token }, /already used/);
    expect(await currency()).toBe("USD");
  });

  it("a yes used many times at the same moment counts once", async () => {
    const args = { customerEmail, lines: [{ product: "Espresso Blend 1kg", quantity: 1 }] };
    const confirmationToken = await ask(alice, "create_order", args);
    const answers = await Promise.all(Array.from({ length: 5 }, () => callOnce(alice, "create_order", { ...args, confirmationToken })));
    expect(answers.filter((a) => !a.isError)).toHaveLength(1);
    expect(answers.find((a) => a.isError)!.content[0].text).toMatch(/already used/);
  });

  it("refuses one that was changed, cut short or made up", async () => {
    const token = await ask(alice, "update_company_settings", settings);
    const middle = Math.floor(token.length / 2);
    const other = token[middle] === "A" ? "B" : "A";
    for (const bad of [token.slice(0, middle) + other + token.slice(middle + 1), token.slice(0, -4), "", "yes", "x".repeat(2000)]) {
      await refused(alice, "update_company_settings", { ...settings, confirmationToken: bad });
    }
    expect(await currency()).toBe("USD");
  });

  it("refuses one given for another input, or for another tool", async () => {
    const token = await ask(alice, "update_company_settings", settings);
    await refused(alice, "update_company_settings", { currency: "JPY", confirmationToken: token });
    await refused(alice, "update_company_settings", { ...settings, salesThreshold: 1, confirmationToken: token });
    await refused(alice, "remove_member", { email: colleague.email, confirmationToken: token });
    expect(await currency()).toBe("USD");
  });

  it("refuses one that has expired", async () => {
    const real = Date.now;
    vi.spyOn(Date, "now").mockImplementation(() => real() - 6 * 60_000);
    let token: string;
    try {
      token = await ask(alice, "update_company_settings", settings);
    } finally {
      vi.restoreAllMocks();
    }
    await refused(alice, "update_company_settings", { ...settings, confirmationToken: token });
  });

  it("refuses one given to a colleague", async () => {
    const token = await ask(colleague, "update_company_settings", settings);
    await refused(alice, "update_company_settings", { ...settings, confirmationToken: token });
    // It is still good for the one it was given to.
    expect((await callOnce(colleague, "update_company_settings", { ...settings, confirmationToken: token })).isError).toBeFalsy();
    await callTool(alice, "update_company_settings", { currency: "USD" });
  });

  it("refuses one replayed by a user of another company", async () => {
    const token = await ask(alice, "update_company_settings", settings);
    await refused(bob, "update_company_settings", { ...settings, confirmationToken: token });
    expect(await currency(bob)).toBe("USD");
    expect(await currency()).toBe("USD");
  });

  it("refuses one when what the user agreed to has changed since", async () => {
    const token = await ask(alice, "update_company_settings", settings);
    await callTool(colleague, "update_company_settings", { currency: "CHF" });
    await refused(alice, "update_company_settings", { ...settings, confirmationToken: token });
    expect(await currency()).toBe("CHF");
    await callTool(alice, "update_company_settings", { currency: "USD" });
  });

  it("refuses one whose owner was demoted in between", async () => {
    const token = await ask(colleague, "update_company_settings", settings);
    const role = (value: string) => AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ? AND "organizationId" = ?').bind(value, colleague.userId, alice.orgId).run();
    await role("member");
    await refused(colleague, "update_company_settings", { ...settings, confirmationToken: token }, /^403/);
    await role("admin");
    expect(await currency()).toBe("USD");
  });
});

describe("the form", () => {
  const params = { name: "update_company_settings", arguments: settings };
  const send = (user: SignedIn, extra: Record<string, unknown> = {}) => modernRpc(user.token, "tools/call", { ...params, ...extra }, FORMS);
  const typed = (confirm: string) => ({ inputResponses: { confirm: { action: "accept", content: { confirm } } } });

  it("does it when the user types the word, and refuses the same answer again", async () => {
    const { requestState } = (await send(alice)).result;
    const done = await send(alice, { requestState, ...typed(" Update ") });
    expect(done.result.isError).toBeFalsy();
    expect(await currency()).toBe("EUR");
    expect((await send(alice, { requestState, ...typed("update") })).result.isError).toBe(true);
    await callTool(alice, "update_company_settings", { currency: "USD" });
  });

  it.each([
    ["another word", typed("yes"), /something else/],
    ["Decline", { inputResponses: { confirm: { action: "decline" } } }, /did not agree/],
    ["closing the form", { inputResponses: { confirm: { action: "cancel" } } }, /did not agree/],
  ])("%s changes nothing", async (_, answer, says) => {
    const { requestState } = (await send(alice)).result;
    const { result } = await send(alice, { requestState, ...answer });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(says);
    expect(await currency()).toBe("USD");
  });

  it("refuses the right word with no state, a changed state, or someone else's", async () => {
    const mine = (await send(alice)).result.requestState as string;
    const theirs = (await send(bob)).result.requestState as string;
    for (const state of [{}, { requestState: `${mine.slice(0, -6)}AAAAAA` }, { requestState: theirs }]) {
      const answer = await send(alice, { ...state, ...typed("update") });
      expect(answer.result?.isError ?? Boolean(answer.error)).toBe(true);
    }
    expect((await send(bob, { requestState: mine, ...typed("update") })).result.isError).toBe(true);
    expect(await currency()).toBe("USD");
    expect(await currency(bob)).toBe("USD");
  });

  it("an app that shows forms can't use the weaker way, not even with a real token", async () => {
    const confirmationToken = await ask(alice, "update_company_settings", settings);
    const { result } = await modernRpc(alice.token, "tools/call", { ...params, arguments: { ...settings, confirmationToken } }, FORMS);
    expect(result.content[0].text).toMatch(/isn't accepted/);
    expect(await currency()).toBe("USD");
  });

  it("never asks for a secret", async () => {
    const { result } = await send(alice);
    expect(JSON.stringify(result.inputRequests)).not.toMatch(/password|token|card|cvc|secret/i);
  });
});

async function waitingReport(): Promise<string> {
  const { runId } = (await callTool(alice, "start_sales_report", { year: 2023 })).structuredContent;
  await vi.waitUntil(async () => (await callOnce(alice, "get_report_status", { runId })).structuredContent.state === "waiting_for_approval", { timeout: 25_000, interval: 300 });
  return runId;
}

/** What could have changed, without the times that always do. */
async function snapshot() {
  const read = async (tool: string) => (await callOnce(alice, tool)).structuredContent;
  const [orders, members, settingsNow, draft] = [await read("list_orders"), await read("list_company_members"), await read("get_company_settings"), await read("view_draft")];
  return { orders: orders.totalMatching, members: members.members.length, settingsNow, draft: draft.lines };
}
