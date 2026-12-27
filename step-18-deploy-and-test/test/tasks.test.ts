// Reports as MCP tasks, spoken to exactly as a client with the Tasks extension
// speaks. Answers are checked with the extension's own official schemas. The
// Workflow runs are real local runs. Company against company is tested in
// test/tenancy/cross-tenant.test.ts.
import { env, introspectWorkflowInstance } from "cloudflare:test";
import { isCreateTaskResultV2, isDetailedTaskV2 } from "@modelcontextprotocol/ext-tasks/core/v2";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedCompany } from "../scripts/seed-my-company";
import { forTenant } from "../src/db";
import { isLongerThanAYear, recordReport } from "../src/reports/store";
import { ANSWER_EVENT, type ReportParams } from "../src/reports/workflow";
import { callTool, ownerClient, shared } from "./helpers/companies";
import { modernRpc, reconnect, signUpAndConnect, TASK_CLIENT, TASKS, type SignedIn } from "./helpers/mcp-client";

const testEnv = env as unknown as { AUTH_DB: D1Database; SALES_REPORTS: Workflow<ReportParams> };
const SHORT = { from: "2026-01-01", to: "2026-06-30" };
const LONG = { from: "2025-06-01", to: "2026-12-01" }; // 18 months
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
/** A second person who signs in to the same company. */
async function colleague(of: SignedIn, role: string): Promise<SignedIn> {
  const person = await signUpAndConnect();
  await testEnv.AUTH_DB.prepare('UPDATE "member" SET "organizationId" = ?, role = ? WHERE "userId" = ?').bind(of.orgId, role, person.userId).run();
  return reconnect(person);
}
const remove = (user: SignedIn) => testEnv.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(user.userId).run();

const generate = (user: SignedIn, range: object, capabilities?: Record<string, unknown>) => modernRpc(user.token, "tools/call", { name: "generate_sales_report", arguments: range }, capabilities);
const get = (user: SignedIn, taskId: string) => modernRpc(user.token, "tasks/get", { taskId });
const cancel = (user: SignedIn, taskId: string) => modernRpc(user.token, "tasks/cancel", { taskId });
const answer = (user: SignedIn, taskId: string, response: unknown, key = "confirm_size") => modernRpc(user.token, "tasks/update", { taskId, inputResponses: { [key]: response } });
const YES = { action: "accept", content: { confirm: true } };
const reaches = (user: SignedIn, taskId: string, status: string) =>
  vi.waitUntil(async () => { const { result } = await get(user, taskId); return result.status === status && result; }, { timeout: 25_000, interval: 300 });
const runStatus = async (taskId: string) => (await (await testEnv.SALES_REPORTS.get(taskId)).status()).status;
/** Starts a task and waits until it asks its question. */
async function asking(user: SignedIn): Promise<string> {
  const { result } = await generate(user, LONG);
  await reaches(user, result.taskId, "input_required");
  return result.taskId;
}

beforeAll(async () => {
  alice = await newCompany();
});

describe("a report as a task", () => {
  it("the server says it supports the extension, beside the one for skills", async () => {
    const { result } = await modernRpc(alice.token, "server/discover", {});
    expect(result.capabilities.extensions).toMatchObject({ [TASKS]: {}, "io.modelcontextprotocol/skills": expect.anything() });
  });

  it("gives a handle at once, reports its progress, and ends with the saved report", async () => {
    const { result: handle } = await generate(alice, SHORT);
    expect(isCreateTaskResultV2(handle), JSON.stringify(handle)).toBe(true);
    expect(handle).toMatchObject({ resultType: "task", status: "working", ttlMs: null, statusMessage: expect.any(String) });
    expect((handle as unknown as { content: unknown }).content).toEqual([]); // the SDK adds an empty one; resultType tells them apart
    expect(["queued", "running", "waiting"]).toContain(await runStatus(handle.taskId)); // the ID is the run's ID

    const task = await reaches(alice, handle.taskId, "completed");
    expect(isDetailedTaskV2(task), JSON.stringify(task)).toBe(true);
    expect(task).toMatchObject({ resultType: "complete", taskId: handle.taskId, createdAt: handle.createdAt });
    // The same answer as the tool for clients without tasks gives.
    const { structuredContent } = await callTool(alice, "get_report_status", { runId: handle.taskId });
    expect(task.result).toMatchObject({ structuredContent, content: [{ type: "text", text: expect.stringMatching(/NOT published/) }] });
    expect(structuredContent).toMatchObject({ ...SHORT, state: "waiting_for_approval" });
    expect(structuredContent.report.orders).toBeGreaterThan(0);

    // Approving, and even cancelling the draft, never moves a finished task.
    expect((await cancel(alice, handle.taskId)).result).toMatchObject({ resultType: "complete" });
    expect((await callTool(alice, "get_report_status", { runId: handle.taskId })).structuredContent.state).toBe("waiting_for_approval");
    await callTool(alice, "approve_report", { runId: handle.taskId });
    await vi.waitUntil(async () => (await get(alice, handle.taskId)).result.result.structuredContent.state === "published", { timeout: 25_000, interval: 300 });
    expect((await get(alice, handle.taskId)).result.status).toBe("completed");
  });

  it("a client that doesn't declare the extension gets a plain result it can follow with a tool", async () => {
    const user = await newCompany();
    const { result } = await generate(user, SHORT, {});
    expect(result).toMatchObject({ resultType: "complete", structuredContent: { ...SHORT, finished: false }, content: [{ type: "text", text: expect.stringMatching(/get_report_status/) }] });
    const taskId = result.structuredContent.runId;
    for (const [method, params] of [["tasks/get", {}], ["tasks/cancel", {}], ["tasks/update", { inputResponses: {} }]] as const) {
      const { error } = await modernRpc(user.token, method, { taskId, ...params }, {});
      expect(error, method).toMatchObject({ code: -32021, data: { requiredCapabilities: { extensions: { [TASKS]: {} } } } });
    }
    expect((await callTool(user, "generate_sales_report", SHORT)).structuredContent.runId).toBe(taskId); // an older client, too
  });

  it("refuses dates that make no sense, without starting anything", async () => {
    for (const [range, message] of [
      [{ from: "2026-02-01", to: "2026-01-01" }, /must not be after/],
      [{ from: "2026-01-01", to: "2099-01-01" }, /in the future/],
      [{ from: "1995-01-01", to: "2026-01-01" }, /at most 10 years/],
      // Ten years and one day.
      [{ from: "2010-03-01", to: "2020-03-01" }, /at most 10 years/],
      [{ from: "2026-02-31", to: "2026-03-01" }, /Invalid/],
    ] as const) {
      const { result } = await generate(alice, range);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(message);
    }
  });

  it("an ID that isn't one, or belongs to nothing, is answered as not found", async () => {
    for (const taskId of [crypto.randomUUID(), "nonsense"]) {
      for (const { error } of [await get(alice, taskId), await cancel(alice, taskId), await answer(alice, taskId, YES)]) {
        expect(error).toMatchObject({ code: -32602, message: "Task not found." });
      }
    }
  });
});

describe("a report of more than a year", () => {
  it("knows what more than a year is", () => {
    expect(isLongerThanAYear({ from: "2025-01-01", to: "2025-12-31" })).toBe(false);
    expect(isLongerThanAYear({ from: "2025-01-01", to: "2026-01-01" })).toBe(true);
    expect(isLongerThanAYear({ from: "2024-02-29", to: "2025-02-28" })).toBe(false);
  });

  it("asks first, stating the size, and is built after a yes", async () => {
    const user = await newCompany();
    const taskId = await asking(user);
    const { result: task } = await get(user, taskId);
    expect(isDetailedTaskV2(task), JSON.stringify(task)).toBe(true);
    const { params } = task.inputRequests.confirm_size;
    expect(params).toMatchObject({ mode: "form", message: expect.stringMatching(/\d+ orders from 2025-06-01 to 2026-12-01/) });
    const [{ n }] = await forTenant(shared(user.orgId), (db) => db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE order_date BETWEEN $1 AND $2", [LONG.from, LONG.to]));
    expect(params.message).toContain(` ${n} orders `);

    // Things that are not an answer change nothing.
    expect((await answer(user, taskId, YES, "another_key")).result).toMatchObject({ resultType: "complete" });
    expect((await answer(user, taskId, { action: "accept" })).error).toMatchObject({ code: -32602 });
    expect((await get(user, taskId)).result.status).toBe("input_required");

    expect((await answer(user, taskId, YES)).result).toEqual({ resultType: "complete", _meta: expect.anything() });
    const done = await reaches(user, taskId, "completed");
    expect(done.result.structuredContent.report.orders).toBe(n);
    expect((await answer(user, taskId, YES)).result).toMatchObject({ resultType: "complete" }); // too late, and ignored
  });

  it.each([["an unticked box", { action: "accept", content: { confirm: false } }], ["declining", { action: "decline" }], ["closing the form", { action: "cancel" }]])("%s cancels it", async (_, response) => {
    const user = await newCompany();
    const taskId = await asking(user);
    await answer(user, taskId, response);
    const task = await reaches(user, taskId, "cancelled");
    expect(task).toMatchObject({ statusMessage: "You chose not to build this report." });
    expect(isDetailedTaskV2(task)).toBe(true);
    expect((await callTool(user, "get_report_status", { runId: taskId })).structuredContent).toMatchObject({ state: "cancelled", report: null });
  });

  it("only the person who started it may answer: not a colleague, not even an admin", async () => {
    const user = await newCompany();
    const admin = await colleague(user, "admin");
    const taskId = await asking(user);
    expect((await answer(admin, taskId, YES)).error).toMatchObject({ code: -32602, message: expect.stringMatching(/Only the person who started/) });
    expect((await callTool(admin, "continue_or_cancel_report", { runId: taskId, decision: "continue" })).content[0].text).toMatch(/Only the person who started/);
    // Nor does the run take an answer in someone else's name.
    const run = await testEnv.SALES_REPORTS.get(taskId);
    await run.sendEvent({ type: ANSWER_EVENT, payload: { from: { orgId: user.orgId, userId: admin.userId, requestId: crypto.randomUUID() }, goAhead: true } });
    await new Promise((done) => setTimeout(done, 1_500));
    expect((await get(user, taskId)).result.status).toBe("input_required");
    // The control: hers still counts afterwards.
    await answer(user, taskId, YES);
    await reaches(user, taskId, "completed");
  });

  it("a client that can't show a form gets a plain result, and answers with the tool", async () => {
    const user = await newCompany();
    const { result } = await generate(user, LONG, { extensions: TASK_CLIENT.extensions });
    expect(result.resultType).toBe("complete");
    const { runId } = result.structuredContent;
    const state = async () => (await callTool(user, "get_report_status", { runId })).structuredContent;
    await vi.waitUntil(async () => (await state()).state === "waiting_for_confirmation", { timeout: 25_000, interval: 300 });
    expect((await state()).question).toMatch(/more than a year/);
    await callTool(user, "continue_or_cancel_report", { runId, decision: "continue" });
    await vi.waitUntil(async () => (await state()).state === "waiting_for_approval", { timeout: 25_000, interval: 300 });
    expect((await callTool(user, "continue_or_cancel_report", { runId, decision: "continue" })).content[0].text).toMatch(/isn't waiting for an answer/);
  });
});

describe("the person is removed while the task waits in input_required", () => {
  /** A run the test can steer: it records the report as the tool does. */
  async function steered(user: SignedIn) {
    const reportId = crypto.randomUUID();
    await forTenant(shared(user.orgId), (db) => recordReport(db, user.orgId, { reportId, userId: user.userId, ...LONG }), { write: true });
    const run = await introspectWorkflowInstance(testEnv.SALES_REPORTS, reportId);
    const start = () => testEnv.SALES_REPORTS.create({ id: reportId, params: { tenant: { orgId: user.orgId, userId: user.userId, requestId: crypto.randomUUID() }, reportId } });
    return { reportId, run, start };
  }

  it("before their answer is used: the task is cancelled with a clear reason, and no order is read", async () => {
    const user = await newCompany();
    const admin = await colleague(user, "admin");
    const taskId = await asking(user);
    await remove(user);
    expect((await answer(user, taskId, YES)).status).toBe(403); // their token opens nothing any more
    // An answer that was already on its way when they were removed.
    await (await testEnv.SALES_REPORTS.get(taskId)).sendEvent({ type: ANSWER_EVENT, payload: { from: { orgId: user.orgId, userId: user.userId, requestId: crypto.randomUUID() }, goAhead: true } });
    const task = await reaches(admin, taskId, "cancelled");
    expect(task.statusMessage).toMatch(/no longer a member of the company/);
    expect((await callTool(admin, "get_report_status", { runId: taskId })).structuredContent).toMatchObject({ state: "refused", report: null });
  });

  it("without any answer: the run notices within the hour", async () => {
    const user = await newCompany();
    const admin = await colleague(user, "admin");
    const { reportId, run, start } = await steered(user);
    try {
      await run.modify((m) => m.forceEventTimeout({ name: "wait for the answer, hour 1" }));
      await run.modify((m) => m.mockStepError({ name: "take the answer, hour 1" }, new Error("connection lost"), 1)); // time to remove them
      await start();
      await reaches(admin, reportId, "input_required");
      await remove(user);
      const task = await reaches(admin, reportId, "cancelled");
      expect(task.statusMessage).toMatch(/no longer a member/);
    } finally {
      await run.dispose();
    }
  }, 40_000);

  it("the control: an hour without an answer ends nothing while they are still a member", async () => {
    const user = await newCompany();
    const { reportId, run, start } = await steered(user);
    try {
      await run.modify((m) => m.forceEventTimeout({ name: "wait for the answer, hour 1" }));
      await start();
      await run.waitForStepResult({ name: "take the answer, hour 1" });
      expect((await get(user, reportId)).result.status).toBe("input_required");
      await answer(user, reportId, YES);
      await reaches(user, reportId, "completed");
    } finally {
      await run.dispose();
    }
  });
});

describe("cancelling", () => {
  it("terminates the Workflow run, says who did it, and a second cancel is still acknowledged", async () => {
    const user = await newCompany();
    const taskId = await asking(user);
    expect((await cancel(user, taskId)).result).toMatchObject({ resultType: "complete" });
    expect((await get(user, taskId)).result).toMatchObject({ status: "cancelled", statusMessage: "The person who started this report cancelled it." });
    await vi.waitUntil(async () => (await runStatus(taskId)) === "terminated", { timeout: 10_000, interval: 200 });
    expect((await cancel(user, taskId)).result).toMatchObject({ resultType: "complete" });
    expect((await answer(user, taskId, YES)).result).toMatchObject({ resultType: "complete" }); // ignored
    expect((await get(user, taskId)).result.status).toBe("cancelled");
    // The same dates are free again.
    expect((await generate(user, LONG)).result.taskId).not.toBe(taskId);
  });

  it("is for the person who started it, or an admin", async () => {
    const user = await newCompany();
    const [member, admin] = [await colleague(user, "member"), await colleague(user, "admin")];
    const taskId = await asking(user);
    expect((await cancel(member, taskId)).error).toMatchObject({ code: -32602, message: expect.stringMatching(/or an admin/) });
    expect((await get(member, taskId)).result.status).toBe("input_required");
    await callTool(admin, "continue_or_cancel_report", { runId: taskId, decision: "cancel" });
    expect((await get(user, taskId)).result).toMatchObject({ status: "cancelled", statusMessage: "An admin cancelled this report." });
    await vi.waitUntil(async () => (await runStatus(taskId)) === "terminated", { timeout: 10_000, interval: 200 });
  });
});

describe("a task that fails", () => {
  it("is failed with a JSON-RPC error that holds no detail of the database", async () => {
    const user = await newCompany();
    const reportId = crypto.randomUUID();
    await forTenant(shared(user.orgId), (db) => recordReport(db, user.orgId, { reportId, userId: user.userId, ...SHORT }), { write: true });
    const run = await introspectWorkflowInstance(testEnv.SALES_REPORTS, reportId);
    try {
      await run.modify(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "read page 1" }, new Error("secret detail"));
      });
      await testEnv.SALES_REPORTS.create({ id: reportId, params: { tenant: { orgId: user.orgId, userId: user.userId, requestId: crypto.randomUUID() }, reportId } });
      const task = await reaches(user, reportId, "failed");
      expect(isDetailedTaskV2(task), JSON.stringify(task)).toBe(true);
      expect(task.error).toMatchObject({ code: -32603, message: expect.stringMatching(/kept failing/) });
      expect(JSON.stringify(task)).not.toContain("secret");
    } finally {
      await run.dispose();
    }
  });
});
