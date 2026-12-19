// The migration runner (scripts/migrate.ts), tested in Node against the real
// test Postgres. Each test gets its own empty schema, so it neither sees nor
// disturbs the tables test/global-setup.ts created for the Worker tests.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import {
  applyMigrations,
  assertDirectUrl,
  migrationStatus,
  readMigrationFiles,
  type MigrationFile,
} from "../../scripts/migrate";
import { testDatabaseUrl } from "../test-database";

const quiet = () => {};
let client: Client;
let schema: string;

beforeEach(async () => {
  schema = `migrate_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: testDatabaseUrl() });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  // search_path makes unqualified names (schema_migrations, the test tables) land in this schema.
  client = new Client({ connectionString: testDatabaseUrl(), options: `-c search_path=${schema}` });
  await client.connect();
});

afterEach(async () => {
  await client.query(`DROP SCHEMA ${schema} CASCADE`);
  await client.end();
});

const first: MigrationFile = { name: "0001_create_customers.sql", sql: "CREATE TABLE customers (id int PRIMARY KEY, name text NOT NULL);" };
const second: MigrationFile = {
  name: "0002_create_orders.sql",
  sql: "CREATE TABLE orders (id int PRIMARY KEY, customer_id int NOT NULL REFERENCES customers (id));",
};

async function recorded(): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name");
  return rows.map((r) => r.name);
}

async function tableExists(name: string): Promise<boolean> {
  const { rows } = await client.query<{ ok: boolean }>("SELECT to_regclass($1) IS NOT NULL AS ok", [name]);
  return rows[0].ok;
}

describe("applyMigrations", () => {
  it("applies the files in order and records each one", async () => {
    expect(await applyMigrations(client, [first, second], quiet)).toEqual([first.name, second.name]);
    expect(await recorded()).toEqual([first.name, second.name]);
    expect(await tableExists("orders")).toBe(true);
  });

  it("applies nothing the second time", async () => {
    await applyMigrations(client, [first, second], quiet);
    expect(await applyMigrations(client, [first, second], quiet)).toEqual([]);
  });

  it("applies only the new file when one is added later", async () => {
    await applyMigrations(client, [first], quiet);
    expect(await applyMigrations(client, [first, second], quiet)).toEqual([second.name]);
  });

  it("refuses to run if a file that already ran was edited", async () => {
    await applyMigrations(client, [first], quiet);
    const edited = { ...first, sql: first.sql.replace("name text", "full_name text") };
    await expect(applyMigrations(client, [edited, second], quiet)).rejects.toThrow(/changed after it ran/);
    expect(await tableExists("orders")).toBe(false); // nothing after it ran either
  });

  it("refuses to run if a file that already ran was deleted", async () => {
    await applyMigrations(client, [first, second], quiet);
    await expect(applyMigrations(client, [second], quiet)).rejects.toThrow(/missing from db\/migrations/);
  });

  it("refuses a new file numbered before one that already ran", async () => {
    await applyMigrations(client, [first, second], quiet);
    const late = { name: "0001_a_late_addition.sql", sql: "SELECT 1;" };
    await expect(applyMigrations(client, [late, first, second], quiet)).rejects.toThrow(/numbered before/);
  });

  it("rolls a failing file back completely and does not record it", async () => {
    const broken: MigrationFile = {
      name: "0002_broken.sql",
      // The first statement works; the second fails. Neither may remain.
      sql: "CREATE TABLE half_done (id int); INSERT INTO no_such_table VALUES (1);",
    };
    await expect(applyMigrations(client, [first, broken], quiet)).rejects.toThrow(/0002_broken\.sql failed and was rolled back/);
    expect(await recorded()).toEqual([first.name]);
    expect(await tableExists("half_done")).toBe(false);
  });

  it("enforces the foreign key it created: an order must point at a real customer", async () => {
    await applyMigrations(client, [first, second], quiet);
    await client.query("INSERT INTO customers (id, name) VALUES (1, 'Ayesha Traders')");
    await client.query("INSERT INTO orders (id, customer_id) VALUES (10, 1)");
    await expect(client.query("INSERT INTO orders (id, customer_id) VALUES (11, 99)")).rejects.toMatchObject({
      code: "23503", // foreign_key_violation
    });
    await expect(client.query("INSERT INTO customers (id, name) VALUES (1, 'Duplicate')")).rejects.toMatchObject({
      code: "23505", // unique_violation: the primary key
    });
  });

  it("reports status without applying anything", async () => {
    await applyMigrations(client, [first], quiet);
    const lines = await migrationStatus(client, [first, second]);
    expect(lines[0]).toMatch(/^applied {2}0001_create_customers\.sql/);
    expect(lines[1]).toBe("pending  0002_create_orders.sql");
    expect(await tableExists("orders")).toBe(false);
  });
});

describe("readMigrationFiles", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "migrations-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads .sql files in number order and ignores other files", async () => {
    await writeFile(join(dir, "0002_b.sql"), "SELECT 2;");
    await writeFile(join(dir, "0001_a.sql"), "SELECT 1;");
    await writeFile(join(dir, ".gitkeep"), "");
    expect((await readMigrationFiles(dir)).map((f) => f.name)).toEqual(["0001_a.sql", "0002_b.sql"]);
  });

  it("rejects a badly named file", async () => {
    await writeFile(join(dir, "1_Create Tables.sql"), "SELECT 1;");
    await expect(readMigrationFiles(dir)).rejects.toThrow(/NNNN_description\.sql/);
  });

  it("rejects two files with the same number", async () => {
    await writeFile(join(dir, "0001_a.sql"), "SELECT 1;");
    await writeFile(join(dir, "0001_b.sql"), "SELECT 2;");
    await expect(readMigrationFiles(dir)).rejects.toThrow(/share the number 0001/);
  });
});

describe("assertDirectUrl", () => {
  it("rejects Neon's pooled connection string and accepts the direct one", () => {
    expect(() => assertDirectUrl("postgresql://u:p@ep-cool-123-pooler.us-east-2.aws.neon.tech/neondb")).toThrow(/pooled/);
    expect(() => assertDirectUrl("postgresql://u:p@ep-cool-123.us-east-2.aws.neon.tech/neondb")).not.toThrow();
  });
});
