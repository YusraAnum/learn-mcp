// The reminder of a late delivery: Yusra's rule in NOTES.md, decision 22. The
// runs are real local runs. The introspector only takes away the sleeping.
import { env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { morning } from "../src/reminders/schedule";
import type { ReminderParams } from "../src/reminders/workflow";
import { tenantRunId } from "../src/tenant/names";
import { callTool, colleagueOf, ownerClient } from "./helpers/companies";
import { signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

const testEnv = env as unknown as { AUTH_DB: D1Database; DELIVERY_REMINDERS: Workflow<ReminderParams> };
let boss: SignedIn;

// 100 packets of sugar are there, so nothing is low. Order 1, for 30 more, waits for approval.
beforeEach(async () => {
  boss = await signUpAndConnect(undefined, { name: "Boss" });
  await ok(boss, "save_supplier", { name: "Grocer", phone: "0300 1234567" });
  await ok(boss, "save_product", { name: "Sugar", unit: "packets", supplier: "grocer", openingStock: 100 });
  await ok(boss, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 30 }] });
});

async function ok(user: SignedIn, tool: string, args: Record<string, unknown> = {}) {
  const answer = await callTool(user, tool, args);
  expect(answer.isError, answer.content[0].text).toBeFalsy();
  return answer.structuredContent;
}
async function asOwner<Row>(sql: string, ...more: unknown[]): Promise<Row[]> {
  const owner = await ownerClient();
  try {
    await owner.query("BEGIN");
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [boss.orgId]);
    const { rows } = await owner.query(sql, [boss.orgId, ...more]);
    await owner.query("COMMIT");
    return rows as Row[];
  } finally {
    await owner.end();
  }
}
/** Approved without the tool, so that the test can prepare the run first. */
const approvedFor = (daysAgo: number) =>
  asOwner("UPDATE purchase_orders SET status = 'approved', decided_by = 'x', decided_at = now(), expected_on = (now() AT TIME ZONE 'Asia/Karachi')::date - $2::int WHERE org_id = $1", daysAgo);
/** Days can't be waited for, so everything that happened moves into the past. */
async function daysPass(days: number) {
  await asOwner("UPDATE purchase_orders SET expected_on = expected_on - $2::int WHERE org_id = $1", days);
  await asOwner("UPDATE alerts SET raised_at = raised_at - make_interval(days => $2::int), read_at = read_at - make_interval(days => $2::int) WHERE org_id = $1", days);
}
type Alert = { alert: number; kind: string; open: boolean };
const late = async (includeRead = false): Promise<Alert[]> => ((await ok(boss, "list_alerts", { includeRead })).alerts as Alert[]).filter((a) => a.kind === "order_late");
const somethingHappens = () => ok(boss, "record_daily_sales", { sales: [{ product: "sugar", quantity: 1 }] });
const runId = () => tenantRunId(boss, "order", 1);
const start = (orgId = boss.orgId) => testEnv.DELIVERY_REMINDERS.create({ id: runId(), params: { tenant: { orgId, userId: boss.userId, requestId: crypto.randomUUID() }, order: 1 } });
/** A run whose first `mornings` nights take no time. */
async function prepared(mornings: number) {
  const run = await introspectWorkflowInstance(testEnv.DELIVERY_REMINDERS, runId());
  await run.modify(async (m) => m.disableSleeps(Array.from({ length: mornings }, (_, n) => ({ name: `sleep until morning ${n + 1}` }))));
  return run;
}

describe("which mornings", () => {
  it("expected on the 3rd: at 9 o'clock in Pakistan on the 4th, 6th and 8th", () => {
    expect([0, 1, 2].map((n) => morning("2027-01-03", n).toISOString())).toEqual(["2027-01-04T04:00:00.000Z", "2027-01-06T04:00:00.000Z", "2027-01-08T04:00:00.000Z"]);
    expect(morning("2027-02-28", 0).toISOString()).toBe("2027-03-01T04:00:00.000Z");
  });
});

describe("how often (decision 22)", () => {
  it("read on the 4th: nothing on the 5th, a new one on the 6th", async () => {
    await approvedFor(1);
    await somethingHappens();
    expect(await late()).toMatchObject([{ open: true }]);
    await ok(boss, "mark_alerts_read", { alerts: [(await late())[0].alert] });
    await daysPass(1);
    await somethingHappens();
    expect(await late()).toEqual([]);
    await daysPass(1);
    await somethingHappens();
    await somethingHappens();
    expect(await late()).toMatchObject([{ open: true }]);
    expect(await late(true)).toHaveLength(2);
  });

  it("not read yet: the same one stays, however many days pass", async () => {
    await approvedFor(1);
    await somethingHappens();
    await daysPass(6);
    await somethingHappens();
    expect(await late(true)).toHaveLength(1);
  });

  it("read late, on the 7th: the next one is on the 8th, not at once", async () => {
    await approvedFor(4);
    await somethingHappens();
    await ok(boss, "mark_alerts_read", { alerts: [(await late())[0].alert] });
    expect(await late()).toEqual([]);
    await daysPass(1);
    await somethingHappens();
    expect(await late()).toHaveLength(1);
  });

  it("the day itself isn't late", async () => {
    await approvedFor(0);
    await somethingHappens();
    expect(await late()).toEqual([]);
  });
});

describe("the run wakes up by itself", () => {
  it("makes the alert although nobody recorded anything, and waits for the next morning", async () => {
    await approvedFor(1);
    const run = await prepared(1);
    try {
      await start();
      expect(await run.waitForStepResult({ name: "look at the order, morning 1" })).toBe(true);
      expect(await late()).toMatchObject([{ open: true }]);
      const log = (await ok(boss, "list_audit_log", { action: "delivery.remind" })).entries;
      expect(log).toMatchObject([{ user: "system", outcome: "ok" }]);
    } finally {
      await run.dispose();
    }
  });

  it("two mornings with the alert unread make one alert and one line in the log", async () => {
    await approvedFor(1);
    const run = await prepared(2);
    try {
      await start();
      await run.waitForStepResult({ name: "look at the order, morning 2" });
      expect(await late(true)).toHaveLength(1);
      expect((await ok(boss, "list_audit_log", { action: "delivery.remind" })).entries).toHaveLength(1);
    } finally {
      await run.dispose();
    }
  });

  it("still tells the shop when the manager who approved has left", async () => {
    const other = await colleagueOf(boss, "admin");
    await approvedFor(1);
    const run = await prepared(1);
    try {
      await testEnv.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(boss.userId).run();
      await start();
      await run.waitForStepResult({ name: "look at the order, morning 1" });
      expect((await ok(other, "list_alerts")).alerts).toMatchObject([{ kind: "order_late" }]);
    } finally {
      await run.dispose();
    }
  });

  it.each(["received", "cancelled"])("ends without an alert when everything was %s before the morning", async (end) => {
    await approvedFor(0);
    const run = await prepared(1);
    try {
      // The run has read the day and sleeps. Here the sleep takes no time, so the order is finished first.
      if (end === "received") await ok(boss, "receive_goods", { order: 1 });
      else await ok(boss, "cancel_order_remainder", { order: 1 });
      await start();
      await run.waitForStatus("complete");
      expect(await late(true)).toEqual([]);
    } finally {
      await run.dispose();
    }
  });

  it("a run with another company's ID finds no order there, and changes nothing here", async () => {
    await approvedFor(1);
    const other = await signUpAndConnect();
    const run = await prepared(1);
    try {
      await start(other.orgId);
      await run.waitForStatus("complete");
      expect(await late(true)).toEqual([]);
      expect((await ok(other, "list_alerts", { includeRead: true })).alerts).toEqual([]);
    } finally {
      await run.dispose();
    }
  });
});

describe("approving starts it", () => {
  it("with the day from the product's delivery time when nobody said one, and only once", async () => {
    await ok(boss, "set_reorder_level", { product: "sugar", reorderLevel: 45, deliveryDays: 2 });
    const run = await introspectWorkflowInstance(testEnv.DELIVERY_REMINDERS, runId());
    try {
      const { expectedOn } = await ok(boss, "approve_purchase_order", { order: 1, decision: "approve" });
      expect(expectedOn).toMatch(/^\d{4}-\d\d-\d\d$/);
      expect(await run.waitForStepResult({ name: "read the expected day" })).toBe(expectedOn);
      await expect(start()).rejects.toThrow(); // the name is taken
    } finally {
      await run.dispose();
    }
  });

  it("not for a rejected order, nor without a day, and then the question says so", async () => {
    const first = await ok(boss, "approve_purchase_order", { order: 1, decision: "approve" });
    expect(first.expectedOn).toBeNull();
    await ok(boss, "create_purchase_order", { supplier: "grocer", items: [{ product: "sugar", quantity: 1 }] });
    await ok(boss, "approve_purchase_order", { order: 2, decision: "reject" });
    // The names are still free, so neither was started. These two end at once: no day to wait for.
    for (const order of [1, 2]) {
      const params = { tenant: { orgId: boss.orgId, userId: boss.userId, requestId: crypto.randomUUID() }, order };
      await expect(testEnv.DELIVERY_REMINDERS.create({ id: tenantRunId(boss, "order", order), params })).resolves.toBeDefined();
    }
  });

  it("refuses a day more than a year away", async () => {
    const answer = await callTool(boss, "approve_purchase_order", { order: 1, decision: "approve", expectedOn: "2099-01-01" });
    expect(answer.isError).toBe(true);
    expect(answer.content[0].text).toContain("more than a year away");
  });
});
