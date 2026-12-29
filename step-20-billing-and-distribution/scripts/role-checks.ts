// The role check (book lessons 19.8, 19.10 and 19.12): every way a role could
// get around row-level security, read from Postgres's own catalog. It returns
// a list of problems, empty when all is well.
//
// Used in two places with the same SQL:
// - test/roles.test.ts, against the test Postgres, on every npm test;
// - npm run db:roles (and db:roles:prod), against a real Neon branch, so
//   you can see that the branch behind Hyperdrive passes too.
import { Client } from "pg";

export const CONNECTOR = "stockroom_connector";

/** The tables that hold company rows. Every one must carry org_id. */
export const BUSINESS_TABLES = ["customers", "categories", "products", "orders", "order_items", "tenants", "company_settings", "company_playbooks", "policy_documents", "policy_passages", "imports", "import_failures", "reports", "events", "audit_log", "company_billing", "checkout_sessions", "stripe_events"] as const;

/**
 * The one way past row-level security, for a message from Stripe that comes with
 * nobody signed in (migration 0017). Check 10 holds it to exactly that.
 */
const ROUTES = "stripe_routes";
const LOOKUP = "public.company_for_stripe_id";

/** Exactly what the connector may do to each business table. Anything else is a problem. */
const CONNECTOR_GRANTS: Record<(typeof BUSINESS_TABLES)[number], string[]> = {
  customers: ["SELECT"],
  categories: ["SELECT"],
  products: ["SELECT"],
  orders: ["SELECT", "INSERT"],
  order_items: ["SELECT", "INSERT"],
  tenants: ["SELECT"], // only the owner may place a company in a database
  company_settings: ["SELECT", "INSERT", "UPDATE"],
  company_playbooks: ["SELECT", "INSERT", "UPDATE"],
  policy_documents: ["SELECT", "INSERT", "DELETE"], // replaced as a whole, never edited
  policy_passages: ["SELECT", "INSERT"], // deleted only together with their document
  imports: ["SELECT", "INSERT"], // and UPDATE of one column, refused_reason
  import_failures: ["SELECT", "INSERT"],
  reports: ["SELECT", "INSERT"], // and UPDATE of the columns that move it along
  events: ["SELECT", "INSERT"], // and UPDATE of one column, published_at
  company_billing: ["SELECT", "INSERT", "UPDATE"], // changed only by a signed message from Stripe
  checkout_sessions: ["SELECT", "INSERT"], // and UPDATE of one column, completed_at
  stripe_events: ["SELECT", "INSERT"],
  audit_log: ["SELECT"], // and INSERT of every column but its number and time
};
const ALL_PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];

// Schemas that are Postgres's or Neon's own, not ours.
const SYSTEM_SCHEMAS = "('pg_catalog', 'information_schema', 'pg_toast')";

export interface RoleReport {
  connector: { exists: boolean; superuser: boolean; bypassRls: boolean; createRole: boolean; createDb: boolean; neonSuperuser: boolean };
  owner: { name: string; superuser: boolean; bypassRls: boolean } | null;
  problems: string[];
}

export async function checkRoles(client: Client): Promise<RoleReport> {
  const problems: string[] = [];

  // 1. The connector can't skip row-level security or make itself more powerful.
  const connectorRows = (
    await client.query<{ rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean; neon_superuser: boolean }>(
      `SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
              EXISTS (SELECT 1 FROM pg_roles n WHERE n.rolname = 'neon_superuser'
                      AND pg_has_role(r.oid, n.oid, 'MEMBER')) AS neon_superuser
       FROM pg_roles r WHERE r.rolname = $1`,
      [CONNECTOR],
    )
  ).rows;
  const c = connectorRows[0];
  const connector = {
    exists: Boolean(c),
    superuser: c?.rolsuper ?? false,
    bypassRls: c?.rolbypassrls ?? false,
    createRole: c?.rolcreaterole ?? false,
    createDb: c?.rolcreatedb ?? false,
    neonSuperuser: c?.neon_superuser ?? false,
  };
  if (!connector.exists) problems.push(`${CONNECTOR} does not exist: run the migrations.`);
  if (connector.superuser) problems.push(`${CONNECTOR} is a superuser.`);
  if (connector.bypassRls) problems.push(`${CONNECTOR} has BYPASSRLS, so it skips every policy.`);
  if (connector.neonSuperuser) problems.push(`${CONNECTOR} is a member of neon_superuser (made in the console?).`);
  if (connector.createRole) problems.push(`${CONNECTOR} can create roles.`);
  if (connector.createDb) problems.push(`${CONNECTOR} can create databases.`);

  // 2. The owner of the business tables (neondb_owner on Neon). Reported, so
  //    you can see whether forced RLS binds it on this branch.
  const ownerRows = (
    await client.query<{ name: string; rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT DISTINCT r.rolname AS name, r.rolsuper, r.rolbypassrls
       FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace JOIN pg_roles r ON r.oid = t.relowner
       WHERE n.nspname = 'public' AND t.relname = ANY($1::text[])`,
      [BUSINESS_TABLES],
    )
  ).rows;
  const owner = ownerRows[0] ? { name: ownerRows[0].name, superuser: ownerRows[0].rolsuper, bypassRls: ownerRows[0].rolbypassrls } : null;
  if (ownerRows.length > 1) problems.push(`The business tables have ${ownerRows.length} different owners.`);

  if (connector.exists) {
    // 3. The connector's table rights are exactly the ones it needs.
    for (const table of BUSINESS_TABLES) {
      for (const privilege of ALL_PRIVILEGES) {
        const { rows } = await client.query<{ has: boolean }>(
          "SELECT has_table_privilege($1, $2, $3) AS has",
          [CONNECTOR, `public.${table}`, privilege],
        );
        const expected = CONNECTOR_GRANTS[table].includes(privilege);
        if (rows[0].has !== expected) {
          problems.push(`${CONNECTOR} ${expected ? "lacks" : "has"} ${privilege} on ${table}.`);
        }
      }
    }

    // 4. The connector can't change the schema.
    const creates = (
      await client.query<{ nspname: string }>(
        `SELECT nspname FROM pg_namespace
         WHERE nspname NOT IN ${SYSTEM_SCHEMAS} AND nspname NOT LIKE 'pg_temp%' AND nspname NOT LIKE 'pg_toast%'
           AND has_schema_privilege($1, oid, 'CREATE')`,
        [CONNECTOR],
      )
    ).rows;
    for (const { nspname } of creates) problems.push(`${CONNECTOR} may CREATE in schema ${nspname}.`);

    // 5. No SECURITY DEFINER function it can call: such a function runs with
    //    its owner's rights, and so would skip row-level security for it.
    const definers = (
      await client.query<{ name: string }>(
        `SELECT n.nspname || '.' || p.proname AS name
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE p.prosecdef AND n.nspname NOT IN ${SYSTEM_SCHEMAS}
           AND has_function_privilege($1, p.oid, 'EXECUTE')`,
        [CONNECTOR],
      )
    ).rows;
    for (const { name } of definers.filter((d) => d.name !== LOOKUP)) problems.push(`${CONNECTOR} can call SECURITY DEFINER function ${name}.`);

    // 6. No view it can read unless the view runs with the caller's rights
    //    (security_invoker), and no materialized view at all: both would
    //    otherwise read the tables with their owner's rights.
    const views = (
      await client.query<{ name: string; kind: string }>(
        `SELECT n.nspname || '.' || c.relname AS name, c.relkind AS kind
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('v', 'm') AND n.nspname NOT IN ${SYSTEM_SCHEMAS}
           AND has_table_privilege($1, c.oid, 'SELECT')
           AND (c.relkind = 'm' OR NOT coalesce('security_invoker=true' = ANY(c.reloptions), false)
                                AND NOT coalesce('security_invoker=on' = ANY(c.reloptions), false))`,
        [CONNECTOR],
      )
    ).rows;
    for (const { name, kind } of views) {
      problems.push(`${CONNECTOR} can read ${kind === "m" ? "materialized view" : "owner-rights view"} ${name}.`);
    }
  }

  // 7. Row-level security (migration 0006): enabled AND forced on every
  //    business table, with exactly one policy per table, for every command
  //    and every role, whose USING and WITH CHECK both compare org_id with the
  //    company of the transaction. A WITH CHECK of `true` (planted bug 1) or a
  //    policy only for some roles fails here.
  const rls = (
    await client.query<{ table: string; enabled: boolean; forced: boolean }>(
      `SELECT c.relname AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
      [BUSINESS_TABLES],
    )
  ).rows;
  for (const table of BUSINESS_TABLES) {
    const row = rls.find((r) => r.table === table);
    if (!row?.enabled) problems.push(`Row-level security is not enabled on ${table}.`);
    else if (!row.forced) problems.push(`Row-level security is not forced on ${table}, so its owner skips it.`);
  }
  const policies = (
    await client.query<{ table: string; name: string; permissive: string; roles: string[]; cmd: string; qual: string | null; with_check: string | null }>(
      `SELECT tablename AS table, policyname AS name, permissive, roles::text[] AS roles, cmd, qual, with_check
       FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
      [BUSINESS_TABLES],
    )
  ).rows;
  const TENANT_CHECK = "(org_id = current_setting('app.tenant_id'::text, true))";
  for (const table of BUSINESS_TABLES) {
    const own = policies.filter((p) => p.table === table);
    if (own.length !== 1) problems.push(`${table} has ${own.length} policies; expected exactly one (policies are OR-ed, so an extra one can only widen access).`);
    for (const p of own) {
      if (p.permissive !== "PERMISSIVE" || p.cmd !== "ALL" || p.roles.join() !== "public") {
        problems.push(`Policy ${p.name} on ${table} should be PERMISSIVE, FOR ALL commands and for all roles.`);
      }
      if (p.qual !== TENANT_CHECK) problems.push(`Policy ${p.name} on ${table} has USING ${p.qual ?? "(none)"}; expected ${TENANT_CHECK}.`);
      if (p.with_check !== TENANT_CHECK) {
        problems.push(`Policy ${p.name} on ${table} has WITH CHECK ${p.with_check ?? "(none)"}; expected ${TENANT_CHECK}.`);
      }
    }
  }

  // 8. Every table in public with an org_id column is a business table, so a
  //    new table can't slip in without row-level security and this check.
  const withOrgId = (
    await client.query<{ table: string }>(
      `SELECT DISTINCT table_name AS table FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'org_id'`,
    )
  ).rows;
  for (const { table } of withOrgId) {
    if (table !== ROUTES && !(BUSINESS_TABLES as readonly string[]).includes(table)) {
      problems.push(`${table} has org_id but isn't in BUSINESS_TABLES: add row-level security and list it in scripts/role-checks.ts.`);
    }
  }

  // 9. The owner may not TRUNCATE a business table either: TRUNCATE ignores
  //    row-level security and empties a table for every company at once.
  //    (The connector's TRUNCATE is checked in 3. A superuser owner can't be
  //    limited this way, which is one more reason no app role is a superuser.)
  if (owner && !owner.superuser) {
    for (const table of BUSINESS_TABLES) {
      const { rows } = await client.query<{ has: boolean }>(
        "SELECT has_table_privilege($1, $2, 'TRUNCATE') AS has",
        [owner.name, `public.${table}`],
      );
      if (rows[0].has) problems.push(`${owner.name} (the owner) may TRUNCATE ${table}.`);
    }
  }

  // 10. The lookup for Stripe's messages. The connector can add a line for its
  //     own company and call the function, and can't read the table itself.
  if (connector.exists) {
    for (const privilege of ALL_PRIVILEGES) {
      const { rows } = await client.query<{ has: boolean }>("SELECT has_table_privilege($1, $2, $3) AS has", [CONNECTOR, `public.${ROUTES}`, privilege]);
      if (rows[0].has !== (privilege === "INSERT")) problems.push(`${CONNECTOR} ${rows[0].has ? "has" : "lacks"} ${privilege} on ${ROUTES}.`);
    }
    const lines = (await client.query<{ enabled: boolean }>("SELECT relrowsecurity AS enabled FROM pg_class WHERE oid = $1::regclass", [`public.${ROUTES}`])).rows;
    if (!lines[0]?.enabled) problems.push(`Row-level security is not enabled on ${ROUTES}.`);
    const own = (await client.query<{ cmd: string; with_check: string | null }>("SELECT cmd, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = $1", [ROUTES])).rows;
    if (own.length !== 1 || own[0].cmd !== "INSERT" || own[0].with_check !== TENANT_CHECK) problems.push(`${ROUTES} should have one policy: INSERT, WITH CHECK ${TENANT_CHECK}.`);
    const functions = (
      await client.query<{ args: string; result: string; config: string[] | null; anyone: boolean }>(
        `SELECT pg_get_function_identity_arguments(p.oid) AS args, pg_get_function_result(p.oid) AS result, p.proconfig AS config,
                has_function_privilege('public', p.oid, 'EXECUTE') AS anyone
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname || '.' || p.proname = $1`,
        [LOOKUP],
      )
    ).rows;
    const [lookup] = functions;
    if (functions.length !== 1 || lookup.args !== "text" || lookup.result !== "text") problems.push(`${LOOKUP} should be one function that takes one ID and returns one company.`);
    else {
      if (lookup.config?.join() !== "search_path=pg_catalog, pg_temp") problems.push(`${LOOKUP} needs a fixed search_path.`);
      if (lookup.anyone) problems.push(`Anyone can call ${LOOKUP}; only ${CONNECTOR} should.`);
    }
  }

  return { connector, owner, problems };
}

// npm run db:roles prints the report for the branch in .env (or .env.production).
async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error("MIGRATION_DATABASE_URL is not set. Copy .env.example to .env and fill it in.");
  const client = new Client({ connectionString: url });
  client.on("error", (error) => console.error(`Connection error: ${error.message}`));
  await client.connect();
  try {
    const target = new URL(url);
    console.log(`Database: ${target.hostname}${target.pathname}`);
    const report = await checkRoles(client);
    console.log(`Connector ${CONNECTOR}:`, report.connector);
    console.log("Table owner:", report.owner);
    if (report.owner?.bypassRls || report.owner?.superuser) {
      console.log("Note: the owner skips row-level security on this branch, so seeds set the company anyway and the Worker never connects as it.");
    }
    console.log(report.problems.length ? `PROBLEMS:\n- ${report.problems.join("\n- ")}` : "No problems found.");
    if (report.problems.length) process.exitCode = 1;
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
