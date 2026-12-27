// Runs the same numbered migrations on EVERY tenant database, so a dedicated
// company never falls behind the shared one:
//   npm run db:migrate:all           apply every pending file everywhere
//   npm run db:migrate:all:status    show what each database has
//
// - The shared database goes first. If it fails, the run stops there.
// - If a dedicated one fails, the others still run, and the command exits with
//   an error naming it. Running it again only applies what is missing.
// - It also fails if the tenants table names a database that has no URL in the
//   env file, because that database would silently fall behind.
import { join } from "node:path";
import type { Client } from "pg";
import { applyMigrations, migrationStatus, readMigrationFiles, type MigrationFile } from "./migrate.ts";
import { SHARED_BINDING, tenantDatabases, withOwner, type TenantDatabase } from "./tenant-databases.ts";

/** Bindings the tenants table uses that this run has no URL for. Null if this role can't see every company's row. */
export async function forgottenDatabases(shared: Client, databases: TenantDatabase[]): Promise<string[] | null> {
  // On Neon the owner has BYPASSRLS and sees every row. A role that doesn't
  // would see none and report "all fine", so check that first.
  const { rows: policy } = await shared.query<{ active: boolean }>("SELECT row_security_active('tenants') AS active");
  if (policy[0].active) return null;
  const { rows } = await shared.query<{ database_binding: string }>("SELECT DISTINCT database_binding FROM tenants ORDER BY 1");
  const known = new Set(databases.map((d) => d.binding));
  return rows.map((r) => r.database_binding).filter((binding) => !known.has(binding));
}

/** Applies the files to each database in turn. Returns the bindings that failed. */
export async function migrateAll(databases: TenantDatabase[], files: MigrationFile[], log: (line: string) => void = console.log): Promise<string[]> {
  const failed: string[] = [];
  for (const { binding, url } of databases) {
    log(`\n${binding}: ${new URL(url).hostname}${new URL(url).pathname}`);
    try {
      await withOwner(url, (client) => applyMigrations(client, files, log));
    } catch (error) {
      failed.push(binding);
      log(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
      if (binding === SHARED_BINDING) {
        log("The shared database failed, so no dedicated one was touched.");
        break;
      }
    }
  }
  return failed;
}

async function main(): Promise<void> {
  const databases = tenantDatabases(process.env);
  const files = await readMigrationFiles(join(import.meta.dirname, "..", "db", "migrations"));

  if (process.argv.includes("--status")) {
    for (const { binding, url } of databases) {
      console.log(`\n${binding}: ${new URL(url).hostname}${new URL(url).pathname}`);
      console.log((await withOwner(url, (client) => migrationStatus(client, files))).join("\n"));
    }
    return;
  }

  const failed = await migrateAll(databases, files);
  if (failed.length) throw new Error(`\nNot up to date: ${failed.join(", ")}. Fix the cause and run this again.`);
  const forgotten = await withOwner(databases[0].url, (client) => forgottenDatabases(client, databases));
  if (forgotten === null) console.log("\nNote: this role can't read every company's row in tenants, so forgotten databases weren't checked.");
  else if (forgotten.length) {
    throw new Error(`\nCompanies live in ${forgotten.join(", ")}, but the env file has no MIGRATION_DATABASE_URL_... for it, so it was NOT migrated.`);
  }
  console.log(`\nAll ${databases.length} tenant databases are up to date.`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
