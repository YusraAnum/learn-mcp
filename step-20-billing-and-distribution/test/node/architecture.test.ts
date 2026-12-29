// The shape of the code (book lesson 15.10: architecture is the control).
// Row-level security only protects a query if the company is set for its
// transaction, so there must be exactly one way into the database:
// forTenant() in src/db.ts. These checks read the source and fail if
//   - any other file in src/ imports pg (it could open its own connection);
//   - src/db.ts exports any other way to run SQL;
//   - anything outside src/db.ts sets app.tenant_id (the company is set in one place).
// Planted bug 2 (a query outside forTenant) fails here before it ever runs.
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "..", "src");

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((e) => (e.isDirectory() ? sourceFiles(join(dir, e.name)) : Promise.resolve(e.name.endsWith(".ts") ? [join(dir, e.name)] : []))),
  );
  return nested.flat();
}

async function sources(): Promise<{ file: string; text: string }[]> {
  const files = await sourceFiles(SRC);
  return Promise.all(files.map(async (f) => ({ file: relative(SRC, f).replaceAll("\\", "/"), text: await readFile(f, "utf8") })));
}

describe("one way into the database", () => {
  it("only src/db.ts imports pg", async () => {
    const importers = (await sources()).filter(({ text }) => /from\s+["']pg["']|require\(\s*["']pg["']\s*\)/.test(text)).map((s) => s.file);
    expect(importers).toEqual(["db.ts"]);
  });

  it("src/db.ts exports forTenant, the placement lookup, the two doors for payments and nothing else that runs SQL", async () => {
    const db = (await sources()).find((s) => s.file === "db.ts")!.text;
    const exported = [...db.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+(\w+)/gm)].map((m) => m[1]).sort();
    expect(exported).toEqual(["DatabaseUnavailableError", "findStripeCompany", "forBilling", "forTenant", "readPlacement"]);
  });

  it("only src/db.ts sets the company (app.tenant_id)", async () => {
    const setters = (await sources()).filter(({ text }) => text.includes("app.tenant_id") && /set_config/.test(text)).map((s) => s.file);
    expect(setters).toEqual(["db.ts"]);
  });

  it("only src/tenant/context.ts looks up a placement, so tools never learn the tier or the database", async () => {
    const all = await sources();
    expect(all.filter(({ text }) => text.includes("readPlacement")).map((s) => s.file).sort()).toEqual(["db.ts", "tenant/context.ts"]);
    for (const { file, text } of all.filter((s) => s.file.startsWith("tools/") || s.file === "index.ts")) {
      expect(text, file).not.toMatch(/\.tier\b|\.database\b|HYPERDRIVE/);
    }
  });

  it("only src/tenant/names.ts builds a name that starts with a company", async () => {
    const builders = (await sources()).filter(({ text }) => /`org:|["']org:/.test(text)).map((s) => s.file);
    expect(builders).toEqual(["tenant/names.ts"]);
  });

  it("only src/state/ reaches a user's Durable Object, by its tenant name", async () => {
    const all = await sources();
    expect(all.filter(({ text }) => text.includes("USER_STATE")).map((s) => s.file)).toEqual(["state/index.ts"]);
    expect(all.find((s) => s.file === "state/index.ts")!.text).toContain("getByName(tenantObjectName(tenant))");
  });

  it("only the two messages.ts files put work on a queue, always in a tenant envelope", async () => {
    const all = await sources();
    expect(all.filter(({ text }) => /ORDER_IMPORTS|SALES_EVENTS/.test(text) || /\.send(Batch)?\(/.test(text)).map((s) => s.file)).toEqual(["events/messages.ts", "imports/messages.ts"]);
    expect(all.find((s) => s.file === "imports/messages.ts")!.text).toContain("tenant: toEnvelope(tenant)");
    expect(all.find((s) => s.file === "events/messages.ts")!.text).toContain("tenant: toEnvelope(message.tenant)");
  });

  it("only background work finds a company's data without a person (routeForRecords)", async () => {
    const users = (await sources()).filter(({ text }) => text.includes("routeForRecords")).map((s) => s.file).sort();
    expect(users).toEqual(["events/consumer.ts", "imports/consumer.ts", "reports/workflow.ts", "state/user-state.ts", "tenant/context.ts"]);
  });

  it("only src/reports/runs.ts reaches a Workflow run, always with a tenant envelope", async () => {
    const all = await sources();
    expect(all.filter(({ text }) => text.includes("SALES_REPORTS") || /\.sendEvent\(/.test(text)).map((s) => s.file)).toEqual(["reports/runs.ts"]);
    const { text } = all.find((s) => s.file === "reports/runs.ts")!;
    expect(text).toContain("tenant: toEnvelope(tenant)");
    expect(text).toContain("approver: toEnvelope(approver)");
    expect(text).toContain("from: toEnvelope(from)");
  });

  it("only Stripe's own message can change a plan: one file finds its company, and one statement writes the plan", async () => {
    const all = await sources();
    expect(all.filter(({ text }) => text.includes("findStripeCompany")).map((s) => s.file).sort()).toEqual(["billing/webhook.ts", "db.ts"]);
    expect(all.filter(({ text }) => /applyChange\(/.test(text)).map((s) => s.file).sort()).toEqual(["billing/store.ts", "billing/webhook.ts"]);
    expect(all.flatMap(({ text }) => text.match(/(INSERT INTO|UPDATE) company_billing/g) ?? []).sort()).toEqual(["INSERT INTO company_billing", "UPDATE company_billing"]);
    expect(all.filter(({ text }) => text.includes("company_billing")).map((s) => s.file).sort()).toEqual(["billing/store.ts", "db.ts"]);
  });

  it("every tool call is counted in one place, before the tool runs", async () => {
    const { text } = (await sources()).find((s) => s.file === "index.ts")!;
    expect(text.match(/await spend\(tenant, 1\)/g)).toHaveLength(1);
    expect(text.indexOf("await spend(tenant, 1)")).toBeLessThan(text.indexOf("visible(await run())"));
  });

  it("only src/events/webhook.ts sends anything to an address a client gave, and never follows a redirect", async () => {
    const all = await sources();
    const callers = all.filter(({ text }) => /(?<![.\w])fetch\(/.test(text.replace(/^\s*\/\/.*$/gm, ""))).map((s) => s.file).sort();
    expect(callers).toEqual(["auth/cimd-fetch.ts", "auth/pages.ts", "billing/stripe.ts", "events/webhook.ts", "index.ts"]); // stripe.ts: one fixed address; pages.ts: script in the browser; index.ts: its own handler
    const { text } = all.find((s) => s.file === "events/webhook.ts")!;
    expect(text.match(/redirect: "manual"/g)).toHaveLength(1);
    expect(text.match(/method: "POST"/g)).toHaveLength(1);
  });

  it("only create_order, submit_draft and imports save orders, always with their events", async () => {
    const all = await sources();
    expect(all.filter(({ text }) => /INSERT INTO orders/.test(text)).map((s) => s.file).sort()).toEqual(["imports/store.ts", "tools/create-order.ts"]);
    expect(all.filter(({ text }) => /INSERT INTO events/.test(text)).map((s) => s.file)).toEqual(["events/outbox.ts"]);
    for (const { file, text } of all.filter((s) => s.file.startsWith("tools/") || s.file === "index.ts")) {
      for (const call of text.match(/\(db\) => (createOrder|orderFromDraft)\(.*/g) ?? []) expect(text, file).toMatch(new RegExp(`writeWithEvents\\(tenant, ${call.slice(0, 20).replace(/[()]/g, "\\$&")}`));
    }
  });

  it("the limit on requests is 120 a minute for a person, not the high one the tests run with", async () => {
    expect(await readFile(join(SRC, "..", "cloudflare.config.ts"), "utf8")).toContain("simple: { limit: 120, period: 60 }");
  });

  it("only src/security/confirm.ts reads the key that seals confirmations", async () => {
    expect((await sources()).filter(({ text }) => /\bCONFIRMATION_KEY\?/.test(text)).map((s) => s.file)).toEqual(["security/confirm.ts"]);
  });

  it("no screen puts text on the page as HTML: React shows it as text, so a name can't bring a script", async () => {
    const files = (await readdir(join(SRC, "..", "widgets"), { recursive: true })).filter((f) => f.endsWith(".tsx"));
    expect(files.length).toBeGreaterThan(3);
    for (const file of files) expect(await readFile(join(SRC, "..", "widgets", file), "utf8"), file).not.toMatch(/dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|document\.write/);
  });

  it("only src/security/audit.ts writes to the audit log, and nothing changes or deletes a line", async () => {
    const all = await sources();
    expect(all.filter(({ text }) => text.includes("INSERT INTO audit_log")).map((s) => s.file)).toEqual(["security/audit.ts"]);
    for (const { file, text } of all) expect(text, file).not.toMatch(/(UPDATE|DELETE FROM|TRUNCATE) audit_log/);
  });

  it("no tool or the server takes a company or user as input", async () => {
    const tools = (await sources()).filter((s) => s.file.startsWith("tools/"));
    for (const { file, text } of tools) {
      expect(text, file).not.toMatch(/\b(orgId|org_id|userId|tenant)\s*:\s*z\./);
    }
  });
});
