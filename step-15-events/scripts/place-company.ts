// Gives one company its own database, by adding its row to the tenants table:
//   npm run db:place-company -- <orgId> ENTERPRISE
//
// Only the owner can do this, from your machine. No tool can: the connector
// may only read tenants. Do it when the company is new. The script refuses a
// company that already has data in the shared tables, because pointing the
// router elsewhere would make that data disappear from its view; copying it
// across first is a planned migration, not a switch.
import type { Client } from "pg";
import { assertOrgId } from "./seed-my-company.ts";
import { SHARED_BINDING, tenantDatabases, withOwner } from "./tenant-databases.ts";

export async function placeCompany(shared: Client, orgId: string, binding: string): Promise<void> {
  assertOrgId(orgId);
  await shared.query("BEGIN");
  try {
    await shared.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const { rows } = await shared.query<{ has_data: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM customers WHERE org_id = $1) OR EXISTS (SELECT 1 FROM categories WHERE org_id = $1)
           OR EXISTS (SELECT 1 FROM company_settings WHERE org_id = $1)
           OR EXISTS (SELECT 1 FROM company_playbooks WHERE org_id = $1)
           OR EXISTS (SELECT 1 FROM policy_documents WHERE org_id = $1) AS has_data`,
      [orgId],
    );
    if (rows[0].has_data) throw new Error("That company already has data in the shared tables. Copy it to the new database first.");
    await shared.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', $2)", [orgId, binding]);
    await shared.query("COMMIT");
  } catch (error) {
    await shared.query("ROLLBACK");
    if ((error as { code?: string }).code === "23505") {
      throw new Error("Nothing changed: that company is already placed, or another company already has that database.");
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const [orgId, name] = process.argv.slice(2);
  assertOrgId(orgId);
  const databases = tenantDatabases(process.env);
  const target = databases.find((d) => d.binding === `${SHARED_BINDING}_${name}`);
  if (!target) throw new Error("Name a dedicated database from your env file, e.g. ENTERPRISE for MIGRATION_DATABASE_URL_ENTERPRISE.");
  await withOwner(databases[0].url, (client) => placeCompany(client, orgId, target.binding));
  console.log(`Placed ${orgId} in ${target.binding} (${new URL(target.url).hostname}). It takes effect on the company's next call.`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
