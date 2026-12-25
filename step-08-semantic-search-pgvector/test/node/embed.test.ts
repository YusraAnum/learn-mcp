// npm run embed (scripts/embed.ts), with the test embedder, on two fresh
// databases: one shared, one a company's own.
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { chooseEmbedder, databaseOf, loadCompany, readPolicies, restEmbedder } from "../../scripts/embed";
import { migrateAll } from "../../scripts/migrate-all";
import { readMigrationFiles } from "../../scripts/migrate";
import { placeCompany } from "../../scripts/place-company";
import { seedCompany } from "../../scripts/seed-my-company";
import { withOwner, type TenantDatabase } from "../../scripts/tenant-databases";
import { embed, type Embedder } from "../../src/search/embedder";
import { testEmbedder } from "../../src/search/test-embedder";
import { OWNER_ROLE, ownerUrl, superuserUrl } from "../test-database";

const ROOT = join(import.meta.dirname, "..", "..");
const id = crypto.randomUUID().replaceAll("-", "");
const names = [`embed_shared_${id}`, `embed_dedicated_${id}`];
const databases: TenantDatabase[] = [
  { binding: "HYPERDRIVE", url: ownerUrl(names[0]) },
  { binding: "HYPERDRIVE_ENTERPRISE", url: ownerUrl(names[1]) },
];
const ALICE = "alice-embed-test";
const BOB = "bob-embed-test";

const policiesOf = (folder: string) => readPolicies(join(ROOT, "policies", folder));

/** Reads as one company: row-level security is forced on the test owner too. */
async function asCompany<Row extends object>(url: string, orgId: string, sql: string): Promise<Row[]> {
  return withOwner(url, async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const { rows } = await client.query(sql);
    await client.query("COMMIT");
    return rows as Row[];
  });
}
const rules = (url: string, orgId: string) =>
  asCompany<{ document_id: string; line: number; content: string; model: string }>(
    url, orgId, "SELECT document_id, line, content, embedding_model AS model FROM policy_passages ORDER BY document_id, line");

let admin: Client;

beforeAll(async () => {
  admin = new Client({ connectionString: superuserUrl() });
  await admin.connect();
  for (const name of names) {
    await admin.query(`CREATE DATABASE ${name} OWNER ${OWNER_ROLE}`);
    const superuser = new Client({ connectionString: superuserUrl(name) });
    await superuser.connect();
    await superuser.query("CREATE EXTENSION vector");
    await superuser.end();
  }
  expect(await migrateAll(databases, await readMigrationFiles(join(ROOT, "db", "migrations")), () => {})).toEqual([]);
  await withOwner(databases[0].url, (client) => placeCompany(client, BOB, "HYPERDRIVE_ENTERPRISE"));
  await withOwner(databases[0].url, (client) => seedCompany(client, ALICE));
  await withOwner(databases[1].url, (client) => seedCompany(client, BOB));
}, 60_000);
afterAll(async () => {
  for (const name of names) await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
  await admin.end();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the policy files", () => {
  it("have one rule per line, and different discount limits for the two companies", async () => {
    const [alice, bob] = await Promise.all([policiesOf("alice-shared"), policiesOf("bob-enterprise")]);
    for (const policies of [alice, bob]) expect(policies.map((p) => p.documentId)).toEqual(["credit-terms", "discounts", "returns"]);
    const firstRule = (policies: typeof alice) => policies.find((p) => p.documentId === "discounts")?.passages[0];
    expect(firstRule(alice)).toMatchObject({ line: 3, content: expect.stringContaining("15%") });
    expect(firstRule(bob)).toMatchObject({ line: 3, content: expect.stringContaining("10%") });
  });
});

describe("loading a company", { timeout: 30_000 }, () => {
  it("finds each company's own database from the tenants table", async () => {
    expect((await databaseOf(databases, ALICE)).binding).toBe("HYPERDRIVE");
    expect((await databaseOf(databases, BOB)).binding).toBe("HYPERDRIVE_ENTERPRISE");
    await expect(databaseOf([databases[0]], BOB)).rejects.toThrow(/HYPERDRIVE_ENTERPRISE/);
  });

  it("stores every rule with its line and model, for that company only", async () => {
    const policies = await policiesOf("alice-shared");
    const done = await withOwner(databases[0].url, (client) => loadCompany(client, ALICE, policies, testEmbedder));
    expect(done).toEqual({ documents: 3, passages: 14, products: 16 });
    const stored = await rules(databases[0].url, ALICE);
    expect(stored).toEqual(policies.flatMap((p) => p.passages.map((r) => ({ document_id: p.documentId, ...r, model: "test-words-v1" }))));
    expect(await rules(databases[0].url, BOB)).toEqual([]);
    const missing = await asCompany(databases[0].url, ALICE, "SELECT 1 FROM products WHERE description_embedding IS NULL");
    expect(missing).toEqual([]);
  });

  it("replaces a policy when run again, leaving no old rule behind", async () => {
    const [first] = await policiesOf("alice-shared");
    const shorter = [{ ...first, passages: first.passages.slice(0, 1) }];
    await withOwner(databases[0].url, (client) => loadCompany(client, ALICE, shorter, testEmbedder));
    const stored = await rules(databases[0].url, ALICE);
    expect(stored.filter((r) => r.document_id === first.documentId)).toHaveLength(1);
    expect(stored.filter((r) => r.document_id !== first.documentId)).toHaveLength(10); // the other two are untouched
  });

  it("changes nothing when the model fails or answers with the wrong length", async () => {
    const before = await rules(databases[0].url, ALICE);
    const short: Embedder = { model: "short", embed: async (texts) => texts.map(() => [1, 2, 3]) };
    const policies = await policiesOf("alice-shared");
    await expect(withOwner(databases[0].url, (client) => loadCompany(client, ALICE, policies, short))).rejects.toThrow(/1024 numbers/);
    expect(await rules(databases[0].url, ALICE)).toEqual(before);
  });

  it("refuses a company it can't find", async () => {
    const policies = await policiesOf("alice-shared");
    await expect(withOwner(databases[0].url, (client) => loadCompany(client, "no-such-company", policies, testEmbedder))).rejects.toThrow(/no products/);
  });
});

describe("choosing the embedder", () => {
  it("needs the token unless the test embedder is asked for by name", () => {
    expect(chooseEmbedder({ EMBEDDER: "test" })).toBe(testEmbedder);
    expect(() => chooseEmbedder({})).toThrow(/\.env\.ai/);
    // A token under the name cf reads is not accepted.
    expect(() => chooseEmbedder({ WORKERS_AI_ACCOUNT_ID: "a".repeat(32), CLOUDFLARE_API_TOKEN: "x" })).toThrow(/WORKERS_AI_API_TOKEN/);
  });

  it("never shows the token or the text when Workers AI refuses", async () => {
    vi.stubGlobal("fetch", async () => new Response("bad token secret-token for: private text", { status: 401 }));
    const failed = await embed(restEmbedder("a".repeat(32), "secret-token"), ["private text"]).catch((e: Error) => e);
    expect(String(failed)).toMatch(/401.*token/);
    expect(String(failed)).not.toMatch(/secret-token|private/);
  });
});
