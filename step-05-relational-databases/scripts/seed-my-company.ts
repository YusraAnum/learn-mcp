// Copies the demo company's sample data into your own company, so the account
// you sign in with sees sales when it calls the tools. Run it with:
//   npm run db:seed -- <your organization ID>
//
// Like the migration runner, it runs in Node on your machine, never in the
// Worker, against MIGRATION_DATABASE_URL in the git-ignored .env file.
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

// Parents before children, so every foreign key finds its row. Each statement
// selects the demo rows and writes them again under the target company.
const COPIES: { table: string; sql: string }[] = [
  {
    table: "categories",
    sql: `INSERT INTO categories (org_id, category_id, name)
          SELECT $1, category_id, name FROM categories WHERE org_id = $2
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "customers",
    sql: `INSERT INTO customers (org_id, customer_id, name, email, city)
          SELECT $1, customer_id, name, email, city FROM customers WHERE org_id = $2
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "products",
    sql: `INSERT INTO products (org_id, product_id, category_id, name, list_price)
          SELECT $1, product_id, category_id, name, list_price FROM products WHERE org_id = $2
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "orders",
    sql: `INSERT INTO orders (org_id, order_id, order_number, customer_id, order_date)
          SELECT $1, order_id, order_number, customer_id, order_date FROM orders WHERE org_id = $2
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "order_items",
    sql: `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
          SELECT $1, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = $2
          ON CONFLICT DO NOTHING`,
  },
];

/** Copies the demo company into `orgId`. Returns how many rows each table gained. */
export async function seedCompany(client: Client, orgId: string): Promise<Record<string, number>> {
  assertOrgId(orgId);
  const added: Record<string, number> = {};
  await client.query("BEGIN");
  try {
    for (const { table, sql } of COPIES) {
      const result = await client.query(sql, [orgId, DEMO_ORG]);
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
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error("MIGRATION_DATABASE_URL is not set. Copy .env.example to .env and paste the branch's direct connection string.");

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
