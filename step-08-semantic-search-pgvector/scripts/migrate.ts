// A small migration runner for Neon (or any Postgres). Run it with:
//   npm run db:migrate          apply every new file in db/migrations/
//   npm run db:migrate:status   show which files ran and which are pending
//
// It runs in Node, on your machine, never in the Worker. It reads the
// branch's DIRECT connection string from MIGRATION_DATABASE_URL in the
// git-ignored .env file (see .env.example).
//
// Rules it enforces, so every database built from these files ends up the same:
// - Files are named NNNN_description.sql and run in number order, once each.
// - Each file runs in its own transaction with its schema_migrations row, so a
//   file either applies completely and is recorded, or changes nothing.
// - A file that already ran must never change: its SHA-256 is recorded, and
//   the runner stops if it differs. Fix a mistake with a NEW file instead.
// - A Postgres advisory lock stops two runs from applying the same file at once.
// - From 0006 on, row-level security is forced on every business table. A
//   later migration that reads or writes business rows must set the company
//   first, in its own SQL, exactly as forTenant() and the seed do:
//     SELECT set_config('app.tenant_id', 'the-org-id', true);
//   Each file already runs in its own transaction, so `true` keeps that
//   setting inside the file. Schema changes (ALTER TABLE ...) need no company.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";

export interface MigrationFile {
  name: string;
  sql: string;
}

// Any number works, as long as every run of this runner uses the same one.
const LOCK_ID = 2026_0506;
const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

export function checksum(sql: string): string {
  return createHash("sha256").update(sql).digest("hex");
}

/** Reads db/migrations/*.sql in order, refusing names that would make the order unclear. */
export async function readMigrationFiles(dir: string): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((n) => n.endsWith(".sql")).sort();
  const seen = new Set<string>();
  for (const name of names) {
    const match = FILE_NAME.exec(name);
    if (!match) {
      throw new Error(`${name}: migration files must be named NNNN_description.sql (lowercase, digits and _).`);
    }
    if (seen.has(match[1])) throw new Error(`Two migration files share the number ${match[1]}.`);
    seen.add(match[1]);
  }
  return Promise.all(names.map(async (name) => ({ name, sql: await readFile(join(dir, name), "utf8") })));
}

/**
 * Neon's pooled connection strings (host contains "-pooler") go through
 * PgBouncer in transaction mode, which can't hold a session-level advisory
 * lock. The runner needs the direct connection string.
 */
export function assertDirectUrl(url: string): void {
  if (new URL(url).hostname.includes("-pooler")) {
    throw new Error("MIGRATION_DATABASE_URL is a pooled connection string. Use the branch's direct one (turn off 'Connection pooling' in Neon's Connect dialog).");
  }
}

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name       text        PRIMARY KEY,
    checksum   text        NOT NULL CHECK (length(checksum) = 64),
    applied_at timestamptz NOT NULL DEFAULT now()
  )`;

interface Applied {
  name: string;
  checksum: string;
}

/** Compares the files with what already ran. Throws before anything is applied if history was changed. */
function pendingFiles(files: MigrationFile[], applied: Applied[]): MigrationFile[] {
  const byName = new Map(files.map((f) => [f.name, f]));
  for (const row of applied) {
    const file = byName.get(row.name);
    if (!file) throw new Error(`${row.name} ran on this database but is missing from db/migrations/. Never delete a migration that ran.`);
    if (checksum(file.sql) !== row.checksum) {
      throw new Error(`${row.name} changed after it ran. Undo the edit and put the change in a new migration file.`);
    }
  }
  const done = new Set(applied.map((r) => r.name));
  const pending = files.filter((f) => !done.has(f.name));
  // A new file numbered below one that already ran would run out of order.
  const lastApplied = applied.map((r) => r.name).sort().at(-1);
  const early = lastApplied ? pending.find((f) => f.name < lastApplied) : undefined;
  if (early) throw new Error(`${early.name} is numbered before ${lastApplied}, which already ran. Give it a higher number.`);
  return pending;
}

/** Applies every pending file in order. Returns the names it applied. */
export async function applyMigrations(
  client: Client,
  files: MigrationFile[],
  log: (line: string) => void = console.log,
): Promise<string[]> {
  await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
  try {
    await client.query(CREATE_TABLE);
    const { rows } = await client.query<Applied>("SELECT name, checksum FROM schema_migrations ORDER BY name");
    const pending = pendingFiles(files, rows);
    if (pending.length === 0) log("Nothing to apply: the database is up to date.");

    for (const file of pending) {
      try {
        await client.query("BEGIN");
        await client.query(file.sql);
        await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [file.name, checksum(file.sql)]);
        await client.query("COMMIT");
        log(`Applied ${file.name}`);
      } catch (error) {
        await client.query("ROLLBACK");
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${file.name} failed and was rolled back, so it changed nothing: ${message}`);
      }
    }
    return pending.map((f) => f.name);
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
  }
}

/** Lists every file with whether it ran, without applying anything. */
export async function migrationStatus(client: Client, files: MigrationFile[]): Promise<string[]> {
  const exists = await client.query("SELECT to_regclass('schema_migrations') IS NOT NULL AS ok");
  const applied = exists.rows[0].ok
    ? (await client.query<Applied & { applied_at: Date }>("SELECT name, checksum, applied_at FROM schema_migrations")).rows
    : [];
  const ran = new Map(applied.map((r) => [r.name, r]));
  return files.map((f) => {
    const row = ran.get(f.name);
    if (!row) return `pending  ${f.name}`;
    const state = row.checksum === checksum(f.sql) ? "applied" : "CHANGED";
    return `${state}  ${f.name}  (${row.applied_at.toISOString()})`;
  });
}

async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error("MIGRATION_DATABASE_URL is not set. Copy .env.example to .env and paste the branch's direct connection string.");
  assertDirectUrl(url);

  const files = await readMigrationFiles(join(import.meta.dirname, "..", "db", "migrations"));
  const client = new Client({ connectionString: url });
  client.on("error", (error) => console.error(`Connection error: ${error.message}`));
  await client.connect();
  try {
    // Print the target without the password, so you can see which branch you are changing.
    const target = new URL(url);
    console.log(`Database: ${target.hostname}${target.pathname}`);
    if (process.argv.includes("--status")) {
      const lines = await migrationStatus(client, files);
      console.log(lines.length ? lines.join("\n") : "No migration files yet.");
    } else {
      await applyMigrations(client, files);
    }
  } finally {
    await client.end();
  }
}

// Only when run as a script, not when the tests import this file.
if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
