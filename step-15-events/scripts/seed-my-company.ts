// Copies the demo company's sample data into your own company, so the account
// you sign in with sees sales when it calls the tools. Run it with:
//   npm run db:seed -- <your organization ID>              a company on the shared tables
//   npm run db:seed -- <organization ID> ENTERPRISE        a company with its own database
//
// Like the migration runner, it runs in Node on your machine, never in the
// Worker, against MIGRATION_DATABASE_URL (or MIGRATION_DATABASE_URL_ENTERPRISE)
// in the git-ignored .env file. Seed the database the company really lives in.
//
// - Your organization ID is the "id" of your company in the D1 sign-in
//   database (table "organization"); ask Claude to look it up for you.
// - The rows keep the demo's IDs. That is safe because the company is part of
//   every key: (your org, customer 1) and ('demo', customer 1) are different rows.
// - Running it twice changes nothing the second time (ON CONFLICT DO NOTHING).
// - It copies in one transaction: all of it lands, or none of it.
import { Client } from "pg";

export const DEMO_ORG = "demo";

// Better Auth organization IDs are random letters and digits. Checking the
// shape catches a pasted name, slug or stray quote before anything is written.
const ORG_ID = /^[A-Za-z0-9_-]{8,64}$/;

export function assertOrgId(orgId: string | undefined): asserts orgId is string {
  if (orgId === DEMO_ORG) throw new Error("That is the demo company itself; give your own organization ID.");
  if (!orgId || !ORG_ID.test(orgId)) {
    throw new Error("Give your organization ID (8 to 64 letters, digits, _ or -): npm run db:seed -- <orgId>");
  }
}

// Parents before children, so every foreign key finds its row.
//
// Row-level security is forced on these tables (migration 0006), so one
// statement can't read the demo company and write yours: it sees only the
// company set for the transaction. Each table is copied in two statements,
// switching the company in between with set_config(..., true), the same
// call forTenant() makes in the Worker:
//   1. company = demo:   read the demo rows as JSON (without org_id);
//   2. company = yours:  insert them under your org_id.
// (On Neon, neondb_owner has BYPASSRLS and would see everything anyway; the
// seed still sets the company, so it works for any role and never relies on that.)
const COPIES: { table: string; read: string; write: string }[] = [
  {
    table: "categories",
    read: "SELECT coalesce(jsonb_agg(to_jsonb(t) - 'org_id'), '[]') AS rows FROM categories t WHERE org_id = $1",
    write: `INSERT INTO categories (org_id, category_id, name)
            SELECT $1, r.category_id, r.name FROM jsonb_to_recordset($2) AS r(category_id bigint, name text)
            ON CONFLICT DO NOTHING`,
  },
  {
    table: "customers",
    read: "SELECT coalesce(jsonb_agg(to_jsonb(t) - 'org_id'), '[]') AS rows FROM customers t WHERE org_id = $1",
    write: `INSERT INTO customers (org_id, customer_id, name, email, city)
            SELECT $1, r.customer_id, r.name, r.email, r.city
            FROM jsonb_to_recordset($2) AS r(customer_id bigint, name text, email text, city text)
            ON CONFLICT DO NOTHING`,
  },
  {
    table: "products",
    // Without the embedding: npm run embed makes one for each company.
    read: "SELECT coalesce(jsonb_agg(to_jsonb(t) - 'org_id' - 'description_embedding' - 'description_embedding_model'), '[]') AS rows FROM products t WHERE org_id = $1",
    write: `INSERT INTO products (org_id, product_id, category_id, name, list_price, description)
            SELECT $1, r.product_id, r.category_id, r.name, r.list_price, r.description
            FROM jsonb_to_recordset($2) AS r(product_id bigint, category_id bigint, name text, list_price numeric, description text)
            ON CONFLICT DO NOTHING`,
  },
  {
    table: "orders",
    read: "SELECT coalesce(jsonb_agg(to_jsonb(t) - 'org_id'), '[]') AS rows FROM orders t WHERE org_id = $1",
    write: `INSERT INTO orders (org_id, order_id, order_number, customer_id, order_date)
            SELECT $1, r.order_id, r.order_number, r.customer_id, r.order_date
            FROM jsonb_to_recordset($2) AS r(order_id bigint, order_number text, customer_id bigint, order_date date)
            ON CONFLICT DO NOTHING`,
  },
  {
    table: "order_items",
    read: "SELECT coalesce(jsonb_agg(to_jsonb(t) - 'org_id'), '[]') AS rows FROM order_items t WHERE org_id = $1",
    write: `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
            SELECT $1, r.order_id, r.product_id, r.quantity, r.unit_price
            FROM jsonb_to_recordset($2) AS r(order_id bigint, product_id bigint, quantity integer, unit_price numeric)
            ON CONFLICT DO NOTHING`,
  },
];

/** Sets the company for the rest of this transaction only (the forTenant() call). */
async function setCompany(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

/** Copies the demo company into `orgId`. Returns how many rows each table gained. */
export async function seedCompany(client: Client, orgId: string): Promise<Record<string, number>> {
  assertOrgId(orgId);
  const added: Record<string, number> = {};
  await client.query("BEGIN");
  try {
    for (const { table, read, write } of COPIES) {
      await setCompany(client, DEMO_ORG);
      const { rows } = await client.query<{ rows: unknown[] }>(read, [DEMO_ORG]);
      await setCompany(client, orgId);
      const result = await client.query(write, [orgId, JSON.stringify(rows[0].rows)]);
      added[table] = result.rowCount ?? 0;
    }
    await client.query("COMMIT");
    return added;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function main(): Promise<void> {
  const orgId = process.argv[2];
  assertOrgId(orgId);
  const variable = process.argv[3] ? `MIGRATION_DATABASE_URL_${process.argv[3]}` : "MIGRATION_DATABASE_URL";
  const url = process.env[variable];
  if (!url) throw new Error(`${variable} is not set. Copy .env.example to .env and paste the branch's direct connection string.`);

  const client = new Client({ connectionString: url });
  client.on("error", (error) => console.error(`Connection error: ${error.message}`));
  await client.connect();
  try {
    const target = new URL(url);
    console.log(`Database: ${target.hostname}${target.pathname}`);
    const added = await seedCompany(client, orgId);
    for (const [table, rows] of Object.entries(added)) console.log(`${table}: ${rows} rows added`);
    if (Object.values(added).every((n) => n === 0)) console.log("Nothing new: this company already has the sample data.");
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
