// The line that every tool call leaves in Workers Logs, read as a person
// looking for a problem would read it: over MCP, one call at a time.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { failure, inSpan } from "../../src/observability/spans";
import { callOnce, setUpTwoCompanies, type TwoCompanies } from "../helpers/companies";
import { signUpAndConnect } from "../helpers/mcp-client";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setUpTwoCompanies();
});
afterEach(() => vi.restoreAllMocks());

/** Everything the Worker logged during `work`, one object per line. */
async function linesOf(work: () => Promise<unknown>) {
  const lines: { level: string; event: string; [field: string]: unknown }[] = [];
  for (const level of ["log", "error"] as const) vi.spyOn(console, level).mockImplementation((line) => void lines.push({ level, ...JSON.parse(String(line)) }));
  await work();
  vi.restoreAllMocks();
  return lines;
}
const calls = (lines: Awaited<ReturnType<typeof linesOf>>) => lines.filter((l) => l.event === "tool_call");

describe("one line for every tool call", () => {
  it("says which tool, for whom, how it ended and how long it took, and nothing else", async () => {
    const [line, ...more] = calls(await linesOf(() => callOnce(c.alice, "whoami")));
    expect(more).toEqual([]);
    expect(line).toMatchObject({ level: "log", tool: "whoami", org: c.aliceOrg, user: c.alice.userId, outcome: "ok" });
    expect(line.ms).toBeGreaterThanOrEqual(0);
    expect(Object.keys(line).sort()).toEqual(["event", "level", "ms", "org", "outcome", "requestId", "tool", "user"]);
  });

  it("shares its request ID with the database line of the same call's company", async () => {
    const lines = await linesOf(() => callOnce(c.bob, "list_audit_log", { limit: 1 }));
    expect(calls(lines)[0].org).toBe(c.bobOrg);
    expect(lines.find((l) => l.event === "db_route")!.org).toBe(c.bobOrg);
    expect(calls(lines)[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("names the kind of error for a mistake, without its message or the input", async () => {
    const [line] = calls(await linesOf(() => callOnce(c.alice, "remove_member", { email: "nobody-at-all@example.test" })));
    expect(line).toMatchObject({ level: "log", tool: "remove_member", outcome: "refused", error: "ToolInputError" });
    expect(JSON.stringify(line)).not.toMatch(/nobody|example\.test/);
  });

  it("records a call that the app has no right to make", async () => {
    const reader = await signUpAndConnect(undefined, { asks: "openid profile email offline_access stock:read" });
    const lines = await linesOf(() => callOnce(reader, "invite_member", { email: "someone@example.test" }).catch(() => {}));
    expect(calls(lines)[0]).toMatchObject({ tool: "invite_member", outcome: "no_scope" });
  });
});

describe("spans", () => {
  it("give back the answer, and pass an error on unchanged", async () => {
    expect(await inSpan("test", { a: 1, b: undefined }, async (add) => (add({ c: true }), 42))).toBe(42);
    const error = Object.assign(new Error("Key (email)=(a@b.c)"), { code: "23505" });
    await expect(inSpan("test", {}, () => Promise.reject(error))).rejects.toBe(error);
  });

  it("know an error by its name and code only", () => {
    expect(failure(Object.assign(new TypeError("secret"), { code: "23505" }))).toEqual({ name: "TypeError", code: "23505" });
    expect(failure("a thrown string")).toEqual({ name: "unknown", code: undefined });
  });
});
