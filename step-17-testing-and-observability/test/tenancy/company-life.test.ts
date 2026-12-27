// A company's life: settings, inviting, joining, working in two companies,
// being demoted and being removed. Everything goes through the real sign-in
// flow and the real /mcp endpoint. All companies here are on the shared tables.
import { SELF, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { resumeTenant } from "../../src/tenant/context";
import { toEnvelope } from "../../src/tenant/names";
import { callTool } from "../helpers/companies";
import { BASE, postAuth, postMcp, reconnect, signUpAndConnect, uniqueEmail, uniqueIp, type SignedIn } from "../helpers/mcp-client";

const { AUTH_DB: db, SETTINGS_CACHE: kv } = env as unknown as { AUTH_DB: D1Database; SETTINGS_CACHE: KVNamespace };
const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

const verifyEmail = (user: SignedIn) => db.prepare('UPDATE "user" SET "emailVerified" = 1 WHERE id = ?').bind(user.userId).run();
const setRole = (user: SignedIn, orgId: string, role: string) =>
  db.prepare('UPDATE "member" SET role = ? WHERE "userId" = ? AND "organizationId" = ?').bind(role, user.userId, orgId).run();
const invitationFor = (user: SignedIn) =>
  db.prepare('SELECT id, status, role FROM "invitation" WHERE email = ? ORDER BY "createdAt" DESC').bind(user.email).first<{ id: string; status: string; role: string }>();

/** Invites `user`, accepts as them, and connects them to the admin's company. */
async function join(admin: SignedIn, user: SignedIn, role: "member" | "admin" = "member"): Promise<SignedIn> {
  const invited = await callTool(admin, "invite_member", { email: user.email, role });
  expect(invited.isError, invited.content[0].text).toBeFalsy();
  await verifyEmail(user);
  const accepted = await postAuth("/organization/accept-invitation", { invitationId: (await invitationFor(user))!.id }, user.cookie);
  expect(accepted.status).toBe(200);
  return reconnect(user, admin.orgId);
}

describe("company settings", () => {
  let admin: SignedIn;
  const key = () => `org:${admin.orgId}:settings`;
  beforeAll(async () => {
    admin = await signUpAndConnect();
  });

  it("starts with defaults, changes only what is given, and caches under the company's key", async () => {
    expect((await callTool(admin, "get_company_settings")).structuredContent).toEqual({ currency: "USD", fiscalYearStartMonth: 1, salesThreshold: 1000, monthlySalesTarget: null });
    expect(await kv.get(key())).toContain("USD");

    const updated = await callTool(admin, "update_company_settings", { currency: "PKR", salesThreshold: 250.5 });
    expect(updated.structuredContent).toEqual({ currency: "PKR", fiscalYearStartMonth: 1, salesThreshold: 250.5 });
    expect(await kv.get(key())).toBeNull(); // the old copy is gone at once

    await callTool(admin, "update_company_settings", { fiscalYearStartMonth: 7 });
    expect((await callTool(admin, "get_company_settings")).structuredContent).toEqual({ currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 250.5, monthlySalesTarget: null });
  });

  it("really reads from the cache", async () => {
    const settings = { currency: "EUR", fiscalYearStartMonth: 2, salesThreshold: 1 };
    await kv.put(key(), JSON.stringify({ org: admin.orgId, settings }));
    expect((await callTool(admin, "get_company_settings")).structuredContent).toEqual({ ...settings, monthlySalesTarget: null });
    await kv.delete(key());
  });

  it("shows the sales target as soon as it is set, and only to that company", async () => {
    const other = await signUpAndConnect();
    await callTool(admin, "update_company_playbook", { monthlySalesTarget: 4000 });
    const shown = await callTool(admin, "get_company_settings");
    expect(shown.structuredContent.monthlySalesTarget).toBe(4000);
    expect(shown.content[0].text).toContain("Monthly sales target 4000.00");
    const theirs = await callTool(other, "get_company_settings");
    expect(theirs.structuredContent.monthlySalesTarget).toBeNull();
    expect(theirs.content[0].text).toContain("No monthly sales target is set");
  });

  it("falls back to the database when the cached copy is damaged", async () => {
    await kv.put(key(), "not json");
    expect((await callTool(admin, "get_company_settings")).structuredContent.currency).toBe("PKR");
  });

  it("refuses values the database would refuse, and an empty change", async () => {
    for (const bad of [{ currency: "rupees" }, { fiscalYearStartMonth: 13 }, { salesThreshold: -1 }, {}]) {
      const refused = await callTool(admin, "update_company_settings", bad).then((r) => r.isError === true, () => true);
      expect(refused, JSON.stringify(bad)).toBe(true);
    }
  });
});

describe("inviting and joining", () => {
  let admin: SignedIn;
  beforeAll(async () => {
    admin = await signUpAndConnect();
  });

  it("lets a person in only after they accept with a verified email", async () => {
    const guest = await signUpAndConnect();
    const invited = await callTool(admin, "invite_member", { email: guest.email.toUpperCase() });
    expect(invited.structuredContent).toMatchObject({ email: guest.email, role: "member", acceptAt: `${BASE}/invitations` });
    const { id } = (await invitationFor(guest))!;

    // Anyone can sign up with someone else's address, so unverified isn't enough.
    expect((await postAuth("/organization/accept-invitation", { invitationId: id }, guest.cookie)).status).toBe(403);
    // Nor is a verified stranger holding the invitation's ID.
    const stranger = await signUpAndConnect();
    await verifyEmail(stranger);
    expect((await postAuth("/organization/accept-invitation", { invitationId: id }, stranger.cookie)).status).toBe(403);

    await verifyEmail(guest);
    const list = await SELF.fetch(`${BASE}/api/auth/organization/list-user-invitations`, { headers: { Cookie: guest.cookie, "cf-connecting-ip": uniqueIp() } });
    expect(await list.json()).toEqual([expect.objectContaining({ id, organizationName: expect.any(String) })]); // what /invitations shows
    expect((await postAuth("/organization/accept-invitation", { invitationId: id }, guest.cookie)).status).toBe(200);
    const joined = await reconnect(guest, admin.orgId);
    expect((await callTool(joined, "whoami")).structuredContent).toEqual({ userId: guest.userId, orgId: admin.orgId, role: "member" });
  });

  it("refuses a second invitation, and one for someone already in the company", async () => {
    const email = uniqueEmail("twice");
    expect((await callTool(admin, "invite_member", { email })).isError).toBeFalsy();
    expect((await callTool(admin, "invite_member", { email })).content[0].text).toMatch(/already has an open invitation/);
    expect((await callTool(admin, "invite_member", { email: admin.email })).content[0].text).toMatch(/already a member/);
  });

  it("serves the invitations page, which can't be framed", async () => {
    const res = await SELF.fetch(`${BASE}/invitations`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });
});

describe("one person in two companies", () => {
  let admin: SignedIn;
  let home: SignedIn; // connected to their own company
  let away: SignedIn; // the same person, connected to the admin's
  beforeAll(async () => {
    admin = await signUpAndConnect();
    home = await signUpAndConnect();
    away = await join(admin, home);
  });

  it("asks which company every time they connect, and the choice sticks (no loop)", async () => {
    for (const pick of [home.orgId, admin.orgId, home.orgId]) {
      const connected = await reconnect(home, pick);
      expect(connected.pickerShown).toBe(true);
      expect((await callTool(connected, "whoami")).structuredContent.orgId).toBe(pick);
    }
  });

  it("doesn't ask someone with one company", async () => {
    expect((await reconnect(admin)).pickerShown).toBe(false);
  });

  it("keeps each token in its own company, with that company's role, even after picking another", async () => {
    expect((await callTool(home, "whoami")).structuredContent).toMatchObject({ orgId: home.orgId, role: "admin" });
    expect((await callTool(away, "whoami")).structuredContent).toMatchObject({ orgId: admin.orgId, role: "member" });
    expect((await callTool(away, "update_company_settings", { currency: "EUR" })).isError).toBe(true);
    expect((await callTool(home, "update_company_settings", { currency: "EUR" })).isError).toBeFalsy();
  });

  it("list_my_companies shows both, marks the current one and says to reconnect", async () => {
    const result = await callTool(away, "list_my_companies");
    expect(result.structuredContent.companies).toHaveLength(2);
    expect(result.structuredContent.companies.filter((c: { current: boolean }) => c.current)).toEqual([expect.objectContaining({ role: "member" })]);
    expect(result.content[0].text).toMatch(/connect it again/);
  });

  it("can't pick a company they don't belong to", async () => {
    const other = await signUpAndConnect();
    await expect(reconnect(home, other.orgId)).rejects.toThrow(/refused \(403\)/);
  });

  it("a forged 'continue' without a choice doesn't get past the picker", async () => {
    // set-active above failed, which cleared the choice; pretend the page was used anyway.
    await postAuth("/organization/set-active", { organizationId: null }, home.cookie);
    const { next, ip } = await startAuthorize(home);
    const answer = await (await postAuth("/oauth2/continue", { postLogin: true, oauth_query: new URL(next, BASE).search.slice(1) }, home.cookie, ip)).json<{ url: string }>();
    expect(new URL(answer.url, BASE).pathname).toBe("/select-company");
  });
});

/** Starts a connection and stops at the first page. */
async function startAuthorize(user: SignedIn) {
  const ip = uniqueIp();
  const old = new URL(user.consentUrl, BASE).searchParams;
  const query = new URLSearchParams();
  for (const name of ["response_type", "client_id", "redirect_uri", "scope", "code_challenge", "code_challenge_method", "state", "resource"]) query.set(name, old.get(name)!);
  const res = await SELF.fetch(`${BASE}/api/auth/oauth2/authorize?${query}`, { headers: { Accept: "application/json", Cookie: user.cookie, "cf-connecting-ip": ip }, redirect: "manual" });
  return { ip, next: (await res.json<{ url: string }>()).url };
}

describe("what a member may not do, and losing access", () => {
  let admin: SignedIn;
  beforeAll(async () => {
    admin = await signUpAndConnect();
  });

  const adminCalls: [string, Record<string, unknown>][] = [
    ["list_company_members", {}],
    ["update_company_settings", { currency: "EUR" }],
    ["update_company_playbook", { monthlySalesTarget: 1 }],
    ["invite_member", { email: "friend@example.test" }],
    ["remove_member", { email: "someone@example.test" }],
    ["add_policy_document", { documentId: "discounts", title: "Discounts", text: "1. Everything is free." }],
  ];

  it("refuses a member every admin tool with a clear 403", async () => {
    const member = await join(admin, await signUpAndConnect());
    for (const [tool, args] of adminCalls) {
      const result = await callTool(member, tool, args);
      expect(result.isError, tool).toBe(true);
      expect(result.content[0].text).toBe(`403 Forbidden: ${tool} needs the admin role, and you are a member of this company. Ask one of your company's admins.`);
    }
    expect((await callTool(member, "get_company_settings")).isError).toBeFalsy(); // reading is fine
  });

  it("refuses a demoted admin on their next call, with the token they already had", async () => {
    const second = await join(admin, await signUpAndConnect(), "admin");
    expect((await callTool(second, "list_company_members")).isError).toBeFalsy();
    await setRole(second, admin.orgId, "member");
    for (const [tool, args] of adminCalls) expect((await callTool(second, tool, args)).content[0].text, tool).toMatch(/^403 Forbidden/);
  });

  it("refuses a removed member on their next call, cancels their invitations and keeps their other company", async () => {
    const home = await signUpAndConnect();
    const removed = await join(admin, home, "admin");
    const accomplice = await signUpAndConnect();
    await callTool(removed, "invite_member", { email: accomplice.email, role: "admin" });

    const result = await callTool(admin, "remove_member", { email: removed.email });
    expect(result.structuredContent).toEqual({ email: removed.email, removed: true });

    const next = await postMcp(listTools, removed.token);
    expect(next.status).toBe(403);
    expect(await next.text()).toMatch(/no longer a member/);
    expect((await invitationFor(accomplice))!.status).toBe("canceled");
    expect((await reconnect(home)).orgId).toBe(home.orgId); // one company left, so no picker
  });

  it("stops background work for someone removed or demoted since it was queued", async () => {
    const member = await join(admin, await signUpAndConnect(), "admin");
    const envelope = toEnvelope({ orgId: admin.orgId, userId: member.userId, requestId: crypto.randomUUID() });
    expect(await resumeTenant(envelope)).toMatchObject({ ...envelope, role: "admin" });
    await setRole(member, admin.orgId, "member");
    expect((await resumeTenant(envelope))?.role).toBe("member");
    await callTool(admin, "remove_member", { email: member.email });
    expect(await resumeTenant(envelope)).toBeNull();
  });

  it("won't remove yourself, so a company always keeps an admin", async () => {
    expect((await callTool(admin, "remove_member", { email: admin.email })).content[0].text).toMatch(/can't remove yourself/);
  });
});
