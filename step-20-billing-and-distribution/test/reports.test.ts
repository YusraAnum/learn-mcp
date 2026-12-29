// Yearly reports: the Workflow and the three tools that drive it. The runs are
// real local runs. The introspector only makes a step fail when a test needs
// it to, and removes the waiting between tries.
import { env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedCompany } from "../scripts/seed-my-company";
import { forTenant } from "../src/db";
import { calendarYear, newestOrder, readPage, recordReport } from "../src/reports/store";
import { addPages, type PageTotals } from "../src/reports/totals";
import { APPROVAL_EVENT, type ReportParams } from "../src/reports/workflow";
import { callTool, ownerClient, shared } from "./helpers/companies";
import { signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

const testEnv = env as unknown as { AUTH_DB: D1Database; SALES_REPORTS: Workflow<ReportParams> };
const YEAR = 2026; // the year of the sample orders
let alice: SignedIn;

async function newCompany(): Promise<SignedIn> {
  const user = await signUpAndConnect();
  const owner = await ownerClient();
  try {
    await seedCompany(owner, user.orgId);
  } finally {
    await owner.end();
  }
  return user;
}
const envelope = (user: SignedIn) => ({ orgId: user.orgId, userId: user.userId, requestId: crypto.randomUUID() });
const status = async (user: SignedIn, runId?: string) => (await callTool(user, "get_report_status", runId ? { runId } : {})).structuredContent;
const until = (user: SignedIn, runId: string, state: string) => vi.waitUntil(async () => (await status(user, runId)).state === state, { timeout: 25_000, interval: 300 });
const setRole = (user: SignedIn, role: string) => testEnv.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ?').bind(role, user.userId).run();
const remove = (user: SignedIn) => testEnv.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(user.userId).run();
/** A second person in the same company. */
async function colleague(of: SignedIn, role: string): Promise<{ orgId: string; userId: string }> {
  const { userId } = await signUpAndConnect();
  await testEnv.AUTH_DB.prepare('INSERT INTO "member" ("id", "userId", "organizationId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)').bind(crypto.randomUUID(), userId, of.orgId, role, new Date().toISOString()).run();
  return { orgId: of.orgId, userId };
}
/** Records a report as the tool does, but lets the test prepare the run before it starts. */
async function prepared(user: SignedIn, year = YEAR) {
  const reportId = crypto.randomUUID();
  expect(await forTenant(shared(user.orgId), (db) => recordReport(db, user.orgId, { reportId, userId: user.userId, plan: "team", ...calendarYear(year) }), { write: true })).toBeNull();
  const run = await introspectWorkflowInstance(testEnv.SALES_REPORTS, reportId);
  const start = () => testEnv.SALES_REPORTS.create({ id: reportId, params: { tenant: envelope(user), reportId } });
  const approve = async (approver: { orgId: string; userId: string }) => (await testEnv.SALES_REPORTS.get(reportId)).sendEvent({ type: APPROVAL_EVENT, payload: { approver: { ...approver, requestId: crypto.randomUUID() } } });
  return { reportId, run, start, approve };
}

beforeAll(async () => {
  alice = await newCompany();
});

describe("from start to published", () => {
  it("returns a run ID at once, builds the report, waits, and publishes it after an admin approves", async () => {
    const started = (await callTool(alice, "start_sales_report", { year: YEAR })).structuredContent;
    expect(started).toMatchObject({ year: YEAR, alreadyStarted: false });
    await until(alice, started.runId, "waiting_for_approval");
    const draft = await status(alice);
    expect(draft).toMatchObject({ runId: started.runId, finished: false, error: null, currentStep: "Waiting for an admin's approval" });

    // The figures match the server's other way of adding up the same year.
    const summary = async (groupBy: string) => (await callTool(alice, "get_sales_summary", { groupBy, from: `${YEAR}-01-01`, to: `${YEAR}-12-31` })).structuredContent;
    const months = await summary("month");
    expect(draft.report.revenue).toBeCloseTo(months.total?.revenue ?? months.groups.reduce((s: number, g: { revenue: number }) => s + g.revenue, 0), 2);
    expect(draft.report.byMonth.length).toBeGreaterThan(1);

    // Asking for the same year again starts nothing, even three times at once.
    for (const again of await Promise.all([1, 2, 3].map(() => callTool(alice, "start_sales_report", { year: YEAR })))) {
      expect(again.structuredContent).toEqual({ runId: started.runId, year: YEAR, alreadyStarted: true });
    }

    const approval = await callTool(alice, "approve_report", { runId: started.runId });
    expect(approval.structuredContent).toMatchObject({ approvalSent: true });
    await until(alice, started.runId, "published");
    expect(await status(alice)).toMatchObject({ finished: true, currentStep: "Done", report: draft.report });
    expect((await callTool(alice, "approve_report", { runId: started.runId })).content[0].text).toMatch(/already published/);

    // Published is not in the way of a new one.
    expect((await callTool(alice, "start_sales_report", { year: YEAR })).structuredContent.alreadyStarted).toBe(false);
  });

  it("a year with no orders gives an empty report, and a future year is refused", async () => {
    const { runId } = (await callTool(alice, "start_sales_report", { year: 1999 })).structuredContent;
    await until(alice, runId, "waiting_for_approval");
    expect((await status(alice, runId)).report).toEqual({ orders: 0, units: 0, revenue: 0, byMonth: [], topProducts: [], topCustomers: [] });
    expect((await callTool(alice, "start_sales_report", { year: new Date().getUTCFullYear() + 1 })).content[0].text).toMatch(/in the future/);
  });

  it("a member can start and read a report, but not approve it", async () => {
    const user = await newCompany();
    await setRole(user, "member");
    const { runId } = (await callTool(user, "start_sales_report", { year: YEAR })).structuredContent;
    await until(user, runId, "waiting_for_approval");
    expect((await callTool(user, "approve_report", { runId })).content[0].text).toMatch(/^403 Forbidden: approve_report/);
    expect((await status(user, runId)).state).toBe("waiting_for_approval");
  });
});

describe("the figures", () => {
  it("are the same however many pages the orders are read in, and match a plain count of the table", async () => {
    const reportId = crypto.randomUUID();
    const read = (size: number) =>
      forTenant(
        shared(alice.orgId),
        async (db) => {
          const upTo = await newestOrder(db, alice.orgId);
          const pages: PageTotals[] = [];
          for (let after: number | null = 0; after !== null; after = pages[pages.length - 1].lastOrderId) pages.push(await readPage(db, alice.orgId, { reportId, ...calendarYear(YEAR), after, upTo, size, page: pages.length + 1 }));
          return pages;
        },
        { write: true },
      );
    const [one, many] = [await read(500), await read(7)];
    expect(many.length).toBeGreaterThan(5);
    expect(addPages(many)).toEqual(addPages(one));
    expect(addPages([...many].reverse())).toEqual(addPages(one));

    const count = (sql: string) => forTenant(shared(alice.orgId), (db) => db.query<{ orders: number; units: number; cents: number }>(sql, [alice.orgId]));
    const [plain] = await count(`SELECT count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units, (sum(i.quantity * i.unit_price) * 100)::float8 AS cents
      FROM orders o JOIN order_items i USING (org_id, order_id) WHERE org_id = $1 AND extract(year FROM order_date) = ${YEAR}`);
    expect(addPages(one).total).toEqual(plain);
  });

  it("don't change when orders arrive while the report is being built", async () => {
    await forTenant(shared(alice.orgId), async (db) => {
      const page = (upTo: number) => readPage(db, alice.orgId, { reportId: crypto.randomUUID(), ...calendarYear(YEAR), after: 0, upTo, size: 500, page: 1 });
      const upTo = await newestOrder(db, alice.orgId);
      const before = await page(upTo);
      await db.query(`INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT org_id, 'LATE-1', customer_id, '${YEAR}-06-01' FROM customers WHERE org_id = $1 LIMIT 1`, [alice.orgId]);
      await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, o.order_id, p.product_id, 1, 9 FROM orders o, products p WHERE o.org_id = $1 AND o.order_number = 'LATE-1' AND p.org_id = $1 LIMIT 1", [alice.orgId]);
      expect(await page(upTo)).toEqual(before);
      expect(await page(await newestOrder(db, alice.orgId))).not.toEqual(before); // control
    }, { write: true });
  });
});

describe("two rare cases", () => {
  it("a full page of orders without lines doesn't end the report early", async () => {
    const user = await newCompany();
    await forTenant(shared(user.orgId), async (db) => {
      const after = await newestOrder(db, user.orgId);
      await db.query(`INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT org_id, 'EMPTY-' || n, min(customer_id), '${YEAR}-06-01' FROM customers, generate_series(1, 2) n WHERE org_id = $1 GROUP BY org_id, n`, [user.orgId]);
      const page = await readPage(db, user.orgId, { reportId: crypto.randomUUID(), ...calendarYear(YEAR), after, upTo: await newestOrder(db, user.orgId), size: 2, page: 1 });
      expect(page).toEqual({ lastOrderId: await newestOrder(db, user.orgId), byMonth: [], byProduct: [], byCustomer: [] });
    }, { write: true });
  });

  it("when the other report finishes at that very moment, nothing is recorded and the caller is told so", async () => {
    // The insert finds a report in its way, but the lookup right after finds none.
    const db = { query: async () => [] } as unknown as Parameters<typeof recordReport>[0];
    expect(await recordReport(db, "org", { reportId: crypto.randomUUID(), userId: "u", plan: "team", ...calendarYear(YEAR) })).toBe("try again");
  });
});

describe("a step that fails", () => {
  it("is tried again, and the report is still finished", async () => {
    const user = await newCompany();
    const { reportId, run, start } = await prepared(user);
    try {
      await run.modify(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "save the report" }, new Error("connection lost"), 2);
      });
      await start();
      await until(user, reportId, "waiting_for_approval");
      expect((await status(user, reportId)).report.orders).toBeGreaterThan(0);
    } finally {
      await run.dispose();
    }
  });

  it("every time ends the report as failed, with nothing published, and the year is free again", async () => {
    const user = await newCompany();
    const { reportId, run, start } = await prepared(user);
    try {
      await run.modify(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "read page 1" }, new Error("secret detail of the database"));
      });
      await start();
      await run.waitForStatus("errored");
      const failed = await status(user, reportId);
      expect(failed).toMatchObject({ state: "failed", finished: true, report: null, error: expect.stringMatching(/kept failing.*nothing was published/) });
      expect(JSON.stringify(failed)).not.toContain("secret");
      expect((await callTool(user, "approve_report", { runId: reportId })).content[0].text).toMatch(/can't be approved any more: it is failed/);
      expect((await callTool(user, "start_sales_report", { year: YEAR })).structuredContent.alreadyStarted).toBe(false);
    } finally {
      await run.dispose();
    }
  });

  it("nobody approves in time: the report expires", async () => {
    const user = await newCompany();
    const { reportId, run, start } = await prepared(user);
    try {
      await run.modify((m) => m.forceEventTimeout({ name: "wait for approval" }));
      await start();
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toEqual({ status: "expired" });
      expect(await status(user, reportId)).toMatchObject({ state: "expired", error: expect.stringMatching(/within 3 days/) });
    } finally {
      await run.dispose();
    }
  });

  it("a report whose run disappeared says so, and doesn't block its year", async () => {
    const user = await newCompany();
    const { reportId, run } = await prepared(user); // recorded, but never started
    await run.dispose();
    expect((await status(user, reportId)).state).toBe("building"); // too young to call dead
    const owner = await ownerClient();
    try {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [user.orgId]);
      await owner.query("UPDATE reports SET created_at = now() - interval '2 minutes' WHERE report_id = $1", [reportId]);
      await owner.query("COMMIT");
    } finally {
      await owner.end();
    }
    expect(await status(user, reportId)).toMatchObject({ state: "failed", error: expect.stringMatching(/run stopped/) });
    expect((await callTool(user, "start_sales_report", { year: YEAR })).structuredContent.alreadyStarted).toBe(false);
  });
});

// Side by side, because three of these wait out a real 10 second delay.
describe.concurrent("the right to publish is checked again at the last moment", () => {
  // The first try of the publish step fails after the approval arrived. While
  // the run waits to try again, someone loses their rights.
  for (const [what, lose, reason] of [
    ["the approver is demoted", (_: SignedIn, approver: { userId: string }) => setRole(approver as SignedIn, "member"), /no longer an admin/],
    ["the approver is removed", (_: SignedIn, approver: { userId: string }) => remove(approver as SignedIn), /no longer an admin/],
    ["the starter is removed", (starter: SignedIn) => remove(starter), /no longer a member/],
  ] as const) {
    it(`${what} between approval and publishing: refused, and not published`, async () => {
      const starter = await newCompany();
      const approver = await colleague(starter, "admin");
      const { reportId, run, start, approve } = await prepared(starter);
      try {
        await run.modify((m) => m.mockStepError({ name: "publish" }, new Error("connection lost"), 1));
        await start();
        await until(starter, reportId, "waiting_for_approval");
        await approve(approver);
        await lose(starter, approver);
        await run.waitForStatus("complete"); // after the real 10 second delay
        expect(await run.getOutput()).toEqual({ status: "refused" });
        const [row] = await forTenant(shared(starter.orgId), (db) => db.query<{ status: string; reason: string; approved_by: string | null }>("SELECT status, reason, approved_by FROM reports WHERE report_id = $1", [reportId]));
        expect(row).toEqual({ status: "refused", reason: expect.stringMatching(reason), approved_by: null });
      } finally {
        await run.dispose();
      }
    }, 60_000); // 18 seconds alone, more on a busy computer
  }

  it("a starter removed while the report is being built stops it there", async () => {
    const user = await newCompany();
    const { reportId, run, start } = await prepared(user);
    try {
      await remove(user);
      await start();
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toEqual({ status: "refused" });
      const [row] = await forTenant(shared(user.orgId), (db) => db.query("SELECT status, summary FROM reports WHERE report_id = $1", [reportId]));
      expect(row).toEqual({ status: "refused", summary: null });
    } finally {
      await run.dispose();
    }
  });

  it("the control: with nobody losing anything, a publish that failed once goes through, for a colleague's approval too", async () => {
    const starter = await newCompany();
    const approver = await colleague(starter, "admin");
    const { reportId, run, start, approve } = await prepared(starter);
    try {
      await run.modify(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "publish" }, new Error("connection lost"), 1);
      });
      await start();
      await until(starter, reportId, "waiting_for_approval");
      await approve(approver);
      await run.waitForStatus("complete");
      expect((await status(starter, reportId)).state).toBe("published");
    } finally {
      await run.dispose();
    }
  });
});
