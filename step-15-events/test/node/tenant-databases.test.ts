// The scripts that keep every tenant database the same (scripts/migrate-all.ts)
// and give a company its own (scripts/place-company.ts), against two fresh
// databases of their own, so the Worker tests are never disturbed.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { forgottenDatabases, migrateAll } from "../../scripts/migrate-all";
import { readMigrationFiles, type MigrationFile } from "../../scripts/migrate";
import { placeCompany } from "../../scripts/place-company";
import { seedCompany } from "../../scripts/seed-my-company";
import { tenantDatabases, withOwner, type TenantDatabase } from "../../scripts/tenant-databases";
import { OWNER_ROLE, ownerUrl, superuserUrl } from "../test-database";

const id = crypto.randomUUID().replaceAll("-", "");
const [first, second] = [`fleet_shared_${id}`, `fleet_dedicated_${id}`];
const databases: TenantDatabase[] = [
  { binding: "HYPERDRIVE", url: ownerUrl(first) },
  { binding: "HYPERDRIVE_ENTERPRISE", url: ownerUrl(second) },
];
const quiet = () => {};
const applied = (url: string) => withOwner(url, async (c) => (await c.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name")).rows.map((r) => r.name));

let files: MigrationFile[];
let admin: Client;

beforeAll(async () => {
  files = await readMigrationFiles(join(import.meta.dirname, "..", "..", "db", "migrations"));
  admin = new Client({ connectionString: superuserUrl() });
  await admin.connect();
  for (const name of [first, second]) {
    await admin.query(`CREATE DATABASE ${name} OWNER ${OWNER_ROLE}`);
    // As in test/global-setup.ts: only a superuser may add pgvector here.
    const superuser = new Client({ connectionString: superuserUrl(name) });
    await superuser.connect();
    await superuser.query("CREATE EXTENSION vector");
    await superuser.end();
  }
});
afterAll(async () => {
  for (const name of [first, second]) await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
  await admin.end();
});

// 30 s, not the default 5: these run every migration on two databases, which a busy machine can slow down.
describe("migrating every tenant database in one run", { timeout: 30_000 }, () => {
  it("brings a database that fell behind up to the same version as the others", async () => {
    await migrateAll([databases[0]], files.slice(0, 5), quiet); // drift: only the shared one, and only half way
    expect(await migrateAll(databases, files, quiet)).toEqual([]);
    const names = files.map((f) => f.name);
    expect(await applied(databases[0].url)).toEqual(names);
    expect(await applied(databases[1].url)).toEqual(names);
  });

  it("names the dedicated database that failed, and carries on", async () => {
    const wrong = { binding: "HYPERDRIVE_GONE", url: ownerUrl("no_such_database") };
    expect(await migrateAll([databases[0], wrong, databases[1]], files, quiet)).toEqual(["HYPERDRIVE_GONE"]);
  });

  it("stops at once if the shared database fails", async () => {
    const log: string[] = [];
    expect(await migrateAll([{ binding: "HYPERDRIVE", url: ownerUrl("no_such_database") }, databases[1]], files, (l) => log.push(l))).toEqual(["HYPERDRIVE"]);
    expect(log.join()).not.toContain(second);
  });
});

describe("reading the databases from the env file", () => {
  it("pairs each URL with its binding, the shared one first", () => {
    const found = tenantDatabases({ MIGRATION_DATABASE_URL_ENTERPRISE: "postgresql://o:p@b/x", MIGRATION_DATABASE_URL: "postgresql://o:p@a/x", PATH: "/bin" });
    expect(found.map((d) => d.binding)).toEqual(["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"]);
  });

  it("refuses a missing shared URL, a pooled one, and two names for one database", () => {
    const url = "postgresql://o:p@a/x";
    expect(() => tenantDatabases({ MIGRATION_DATABASE_URL_ENTERPRISE: url })).toThrow(/not set/);
    expect(() => tenantDatabases({ MIGRATION_DATABASE_URL: "postgresql://o:p@a-pooler/x" })).toThrow(/pooled/);
    expect(() => tenantDatabases({ MIGRATION_DATABASE_URL: url, MIGRATION_DATABASE_URL_ENTERPRISE: "postgresql://o:other@a/x" })).toThrow(/same database/);
  });
});

describe("placing a company in its own database", { timeout: 30_000 }, () => {
  it("places a new company once, and never two in one database", async () => {
    await withOwner(databases[0].url, async (client) => {
      await placeCompany(client, "retailer-one", "HYPERDRIVE_ENTERPRISE");
      await expect(placeCompany(client, "retailer-two", "HYPERDRIVE_ENTERPRISE")).rejects.toThrow(/Nothing changed/);
      await expect(placeCompany(client, "retailer-one", "HYPERDRIVE_OTHER")).rejects.toThrow(/Nothing changed/);
    });
  });

  it("refuses a company whose data is already in the shared tables", async () => {
    await withOwner(databases[0].url, async (client) => {
      await seedCompany(client, "busy-company");
      await expect(placeCompany(client, "busy-company", "HYPERDRIVE_BUSY")).rejects.toThrow(/already has data/);
    });
  });

  it("notices a dedicated database the env file forgot, and says so when it can't look", async () => {
    // On Neon the owner bypasses row-level security; here only the superuser does.
    await withOwner(superuserUrl(first), async (client) => {
      expect(await forgottenDatabases(client, databases)).toEqual([]);
      expect(await forgottenDatabases(client, [databases[0]])).toEqual(["HYPERDRIVE_ENTERPRISE"]);
    });
    await withOwner(databases[0].url, async (client) => expect(await forgottenDatabases(client, databases)).toBeNull());
  });
});
