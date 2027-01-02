// SECURITY.md risk 4: nothing that can't be undone happens without a yes, and a
// yes counts once, for one person, one company and exactly one thing.
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { callOnce, callTool, insertRows, ownerClient } from "../helpers/companies";
import { modernRpc, rpc, signUpAndConnect, type SignedIn } from "../helpers/mcp-client";
import { userState } from "../../src/state";

const { AUTH_DB } = env as unknown as { AUTH_DB: D1Database };
const FORMS = { elicitation: { form: {} } };
/** What the tests ask for: an invitation, which is easy to see and to take back. */
const guest = { email: "guest@example.test" };

let alice: SignedIn;
/** Another admin of Alice's company, and an admin of another one. */
let colleague: SignedIn;
let bob: SignedIn;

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
    await insertRows(owner, alice.orgId, "alice_marker");
    // Order 2 is approved, so it has something to cancel.
    await owner.query("BEGIN");
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [alice.orgId]);
    await owner.query("INSERT INTO purchase_orders (org_id, order_number, supplier_id, status, ordered_on, created_by, decided_by, decided_at) SELECT org_id, 2, supplier_id, 'approved', ordered_on, created_by, 'someone', now() FROM purchase_orders WHERE org_id = $1", [alice.orgId]);
    await owner.query("INSERT INTO purchase_order_items (org_id, order_number, product_id, quantity) SELECT org_id, 2, product_id, quantity FROM purchase_order_items WHERE org_id = $1", [alice.orgId]);
    await owner.query("COMMIT");
  } finally {
    await owner.end();
  }
}, 60_000);

// These tests make more than 20 changes a minute, and each starts with no open invitation.
beforeEach(async () => {
  const { runInDurableObject } = await import("cloudflare:test");
  for (const user of [alice, colleague, bob]) await runInDurableObject(userState(user), (_, state) => void state.storage.kv.delete("writes"));
  await takeBack();
});

const takeBack = () => AUTH_DB.prepare('DELETE FROM "invitation"').run();
/** The addresses with an open invitation to this user's company. */
const invited = async (user = alice) =>
  (await AUTH_DB.prepare('SELECT email FROM "invitation" WHERE "organizationId" = ? ORDER BY email').bind(user.orgId).all<{ email: string }>()).results.map((row) => row.email);
const setRole = (role: string) => AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ? AND "organizationId" = ?').bind(role, colleague.userId, alice.orgId).run();
const tokenFrom = (answer: { _meta?: { confirmation?: { token: string } } }) => answer._meta!.confirmation!.token;
const ask = async (user: SignedIn, tool: string, args: Record<string, unknown>) => tokenFrom(await callOnce(user, tool, args));

describe("every tool that can't be undone asks first, and does nothing yet", () => {
  const cases: [string, Record<string, unknown> | (() => Record<string, unknown>), RegExp][] = [
    ["invite_member", { email: "new@example.test", role: "admin" }, /Invite new@example\.test.*as admin/],
    ["remove_member", () => ({ email: colleague.email }), /They lose access on their next call/],
    ["record_daily_sales", { sales: [{ product: "alice_marker product", quantity: 3 }] }, /Record these sales.*3 packets/s],
    ["receive_goods", { items: [{ product: "alice_marker product", quantity: 3 }] }, /as received.*3 packets/s],
    ["decide_stock_request", { request: 1, decision: "approve" }, /The stock goes from 10 to 8/],
    ["approve_purchase_order", { order: 1, decision: "approve" }, /30 packets.*still have to phone/s],
    ["create_purchase_order", { supplier: "alice_marker supplier", items: [{ product: "alice_marker product", quantity: 5 }] }, /Already ordered.*in order 1.*waiting for approval.*in order 2.*still want to write a new order.*5 packets/s],
    ["cancel_order_remainder", { order: 2 }, /still to come from order 2.*30 packets/s],
    ["save_supplier", { name: "alice_marker supplier", phone: "0300 7654321" }, /from "0300 1234567" to "0300 7654321"/],
    ["save_product", { name: "alice_marker product", unit: "boxes" }, /counted in "boxes" \(now "packets"\)/],
    ["set_reorder_level", { product: "alice_marker product", reorderLevel: 50, deliveryDays: 2 }, /reorder level from 45 to 50, and delivery time from not set to 2 days/],
    ["set_buffer_days", { bufferDays: 5 }, /for the whole shop, from 4 to 5/],
  ];

  it.each(cases)("%s", async (tool, input, says) => {
    const args = typeof input === "function" ? input() : input;
    const before = await snapshot();
    const card = await callOnce(alice, tool, args);
    expect(card.isError).toBeFalsy(); // or an app might not open the card
    expect(card._meta.confirmation).toMatchObject({ tool, args, question: expect.stringMatching(says) });
    // What the model reads says that nothing is saved, and holds no token (decision 24).
    const { _meta, ...model } = card;
    expect(model.content[0].text).toMatch(/NOTHING IS SAVED YET/);
    expect(model.structuredContent).toEqual({ waitingForUser: _meta.confirmation.question });
    expect(JSON.stringify(model)).not.toContain(_meta.confirmation.token);
    const form = await modernRpc(alice.token, "tools/call", { name: tool, arguments: args }, FORMS);
    expect(form.result.resultType).toBe("input_required");
    expect(form.result.inputRequests.confirm.params.message).toMatch(says);
    expect(JSON.stringify(form.result)).not.toContain("confirmationToken"); // an app with forms gets no token
    expect(await snapshot()).toEqual(before);
  });

  it("opens the card that holds the button, for each of them", async () => {
    const { tools } = await rpc(alice.token, "tools/list");
    const opens = tools.filter((t: { _meta?: { ui?: { resourceUri?: string } } }) => t._meta?.ui?.resourceUri === "ui://stockroom/confirm-card-v1.html").map((t: { name: string }) => t.name);
    expect(opens.sort()).toEqual(cases.map(([tool]) => tool).sort());
  });

  it("the model can't answer for the user: calling again only asks again", async () => {
    const args = { sales: [{ product: "alice_marker product", quantity: 3 }] };
    const before = await snapshot();
    for (const extra of [{}, {}, { confirmed: true }]) expect((await callOnce(alice, "record_daily_sales", { ...args, ...extra })).structuredContent.waitingForUser).toMatch(/3 packets/);
    const made = await callOnce(alice, "record_daily_sales", { ...args, confirmationToken: "yes" });
    expect(made.content[0].text).toMatch(/can't be used/);
    expect(await snapshot()).toEqual(before);
  });

  it("asks before a new product's opening stock, because that is a quantity too", async () => {
    const before = await snapshot();
    const answer = await callOnce(alice, "save_product", { name: "Misheard tea", unit: "packets", openingStock: 40 });
    expect(answer.structuredContent.waitingForUser).toMatch(/with 40 "packets" on the shelf/);
    expect(await snapshot()).toEqual(before);
  });

  it("is the full list: every tool marked destructive is in it", async () => {
    const { tools } = await rpc(alice.token, "tools/list");
    const destructive = tools.filter((t: { annotations: { destructiveHint: boolean } }) => t.annotations.destructiveHint).map((t: { name: string }) => t.name);
    expect(cases.map(([tool]) => tool)).toEqual(expect.arrayContaining(destructive));
  });

  it("asks nobody about something they may not do", async () => {
    await setRole("member");
    const answer = await callOnce(colleague, "remove_member", { email: alice.email });
    await setRole("admin");
    expect(answer.content[0].text).toMatch(/^403/);
    expect(answer.structuredContent).toBeUndefined();
  });
});

describe("the card's button, for apps without forms", () => {
  const refused = async (user: SignedIn, tool: string, args: Record<string, unknown>, says = /can't be used/) => {
    const answer = await callOnce(user, tool, args);
    expect(answer.isError).toBe(true);
    expect(answer.content[0].text).toMatch(says);
    expect(answer.structuredContent).toBeUndefined(); // and no fresh token to try with
  };

  it("does it once the token comes back, and never a second time", async () => {
    const token = await ask(alice, "invite_member", guest);
    expect((await callOnce(alice, "invite_member", { ...guest, confirmationToken: token })).isError).toBeFalsy();
    expect(await invited()).toEqual([guest.email]);
    await takeBack();
    // Everything is as it was when she said yes, so the seal fits again. It is used up.
    await refused(alice, "invite_member", { ...guest, confirmationToken: token }, /already used/);
    expect(await invited()).toEqual([]);
  });

  it("a yes used many times at the same moment counts once", async () => {
    const confirmationToken = await ask(alice, "invite_member", guest);
    const answers = await Promise.all(Array.from({ length: 5 }, () => callOnce(alice, "invite_member", { ...guest, confirmationToken })));
    expect(answers.filter((a) => !a.isError)).toHaveLength(1);
    expect(answers.find((a) => a.isError)!.content[0].text).toMatch(/already used/);
    expect(await invited()).toEqual([guest.email]);
  });

  it("refuses one that was changed, cut short or made up", async () => {
    const token = await ask(alice, "invite_member", guest);
    const middle = Math.floor(token.length / 2);
    const other = token[middle] === "A" ? "B" : "A";
    for (const bad of [token.slice(0, middle) + other + token.slice(middle + 1), token.slice(0, -4), "", "yes", "x".repeat(2000)]) {
      await refused(alice, "invite_member", { ...guest, confirmationToken: bad });
    }
    expect(await invited()).toEqual([]);
  });

  it("refuses one given for another input, or for another tool", async () => {
    const token = await ask(alice, "invite_member", guest);
    await refused(alice, "invite_member", { email: "other@example.test", confirmationToken: token });
    await refused(alice, "invite_member", { ...guest, role: "admin", confirmationToken: token });
    await refused(alice, "remove_member", { email: colleague.email, confirmationToken: token });
    expect(await invited()).toEqual([]);
  });

  it("refuses one that has expired", async () => {
    const real = Date.now;
    vi.spyOn(Date, "now").mockImplementation(() => real() - 6 * 60_000);
    let token: string;
    try {
      token = await ask(alice, "invite_member", guest);
    } finally {
      vi.restoreAllMocks();
    }
    await refused(alice, "invite_member", { ...guest, confirmationToken: token });
  });

  it("refuses one given to a colleague", async () => {
    const token = await ask(colleague, "invite_member", guest);
    await refused(alice, "invite_member", { ...guest, confirmationToken: token });
    // It is still good for the one it was given to.
    expect((await callOnce(colleague, "invite_member", { ...guest, confirmationToken: token })).isError).toBeFalsy();
  });

  it("refuses one replayed by a user of another company", async () => {
    const token = await ask(alice, "invite_member", guest);
    await refused(bob, "invite_member", { ...guest, confirmationToken: token });
    expect(await invited(bob)).toEqual([]);
    expect(await invited()).toEqual([]);
  });

  it("refuses one when what the user agreed to has changed since", async () => {
    const token = await ask(alice, "remove_member", { email: colleague.email });
    await AUTH_DB.prepare('UPDATE "member" SET "organizationId" = ? WHERE "userId" = ? AND "organizationId" = ?').bind(bob.orgId, colleague.userId, alice.orgId).run();
    await refused(alice, "remove_member", { email: colleague.email, confirmationToken: token }, /not a member of your company/);
    await AUTH_DB.prepare('UPDATE "member" SET "organizationId" = ? WHERE "userId" = ? AND "organizationId" = ?').bind(alice.orgId, colleague.userId, bob.orgId).run();
  });

  it("refuses one whose owner was demoted in between", async () => {
    const token = await ask(colleague, "invite_member", guest);
    await setRole("member");
    await refused(colleague, "invite_member", { ...guest, confirmationToken: token }, /^403/);
    await setRole("admin");
    expect(await invited()).toEqual([]);
  });
});

describe("the form", () => {
  const params = { name: "invite_member", arguments: guest };
  const send = (user: SignedIn, extra: Record<string, unknown> = {}) => modernRpc(user.token, "tools/call", { ...params, ...extra }, FORMS);
  const typed = (confirm: string) => ({ inputResponses: { confirm: { action: "accept", content: { confirm } } } });

  it("does it when the user types the word, and refuses the same answer again", async () => {
    const { requestState } = (await send(alice)).result;
    const done = await send(alice, { requestState, ...typed(` ${guest.email.toUpperCase()} `) });
    expect(done.result.isError).toBeFalsy();
    expect(await invited()).toEqual([guest.email]);
    expect((await send(alice, { requestState, ...typed(guest.email) })).result.isError).toBe(true);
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
    expect(await invited()).toEqual([]);
  });

  it("refuses the right word with no state, a changed state, or someone else's", async () => {
    const mine = (await send(alice)).result.requestState as string;
    const theirs = (await send(bob)).result.requestState as string;
    for (const state of [{}, { requestState: `${mine.slice(0, -6)}AAAAAA` }, { requestState: theirs }]) {
      const answer = await send(alice, { ...state, ...typed(guest.email) });
      expect(answer.result?.isError ?? Boolean(answer.error)).toBe(true);
    }
    expect((await send(bob, { requestState: mine, ...typed(guest.email) })).result.isError).toBe(true);
    expect(await invited()).toEqual([]);
    expect(await invited(bob)).toEqual([]);
  });

  it("an app that shows forms can't use the card's way, not even with a real token", async () => {
    const confirmationToken = await ask(alice, "invite_member", guest);
    const { result } = await modernRpc(alice.token, "tools/call", { ...params, arguments: { ...guest, confirmationToken } }, FORMS);
    expect(result.content[0].text).toMatch(/isn't accepted/);
    expect(await invited()).toEqual([]);
  });

  it("never asks for a secret", async () => {
    const { result } = await send(alice);
    expect(JSON.stringify(result.inputRequests)).not.toMatch(/password|token|card|cvc|secret/i);
  });
});

/** What could have changed. */
async function snapshot() {
  const { members } = (await callOnce(alice, "list_company_members")).structuredContent;
  const stock = (await callOnce(alice, "get_low_stock_products", { show: "all" })).structuredContent;
  const { suppliers } = (await callOnce(alice, "list_suppliers")).structuredContent;
  const { orders } = (await callOnce(alice, "list_purchase_orders")).structuredContent;
  expect([stock.products.length, suppliers.length, orders.length]).toEqual([1, 1, 2]);
  return { members: members.length, invited: await invited(), stock, suppliers, orders };
}
