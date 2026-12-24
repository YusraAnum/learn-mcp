// Two real companies for the isolation tests (data matrix and query check):
// - Alice's company: the full sample data (452 orders), from the seed script.
// - Bob's company: one row in every table, every name marked BOB-MARKER, so
//   any leak of Bob's data into Alice's answers is easy to spot. Bob's IDs are
//   1, the same as Alice's first customer, product and order, so a join that
//   matches on the ID but forgets org_id would pick up Bob's row.
// Both are written by the OWNER, which (like any role) must set the company:
// row-level security is forced on these tables.
import { env } from "cloudflare:test";
import { Client } from "pg";
import { seedCompany } from "../../scripts/seed-my-company";
import { rpc, signUpAndConnect, type SignedIn } from "./mcp-client";

const testEnv = env as unknown as { TEST_OWNER_URL: string };

export const MARKER = "BOB-MARKER";
export const BOB_EMAIL = "bob-marker@bob-company.example";
export const BOB_PRODUCT = `${MARKER} Product`;
export const BOB_ORDER = `${MARKER}-0001`;

export interface TwoCompanies {
  alice: SignedIn;
  bob: SignedIn;
  aliceOrg: string;
  bobOrg: string;
}

export async function callTool(user: SignedIn, name: string, args: Record<string, unknown> = {}) {
  return rpc(user.token, "tools/call", { name, arguments: args });
}

export async function ownerClient(): Promise<Client> {
  const client = new Client({ connectionString: testEnv.TEST_OWNER_URL });
  client.on("error", () => {});
  await client.connect();
  return client;
}

export async function setUpTwoCompanies(): Promise<TwoCompanies> {
  const alice = await signUpAndConnect();
  const bob = await signUpAndConnect();
  const aliceOrg = (await callTool(alice, "whoami")).structuredContent.orgId as string;
  const bobOrg = (await callTool(bob, "whoami")).structuredContent.orgId as string;

  const client = await ownerClient();
  try {
    await seedCompany(client, aliceOrg);
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [bobOrg]);
    await client.query("INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, $2)", [bobOrg, `${MARKER} Category`]);
    await client.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, $2, $3, $4)", [
      bobOrg,
      `${MARKER} Customer`,
      BOB_EMAIL,
      `${MARKER} City`,
    ]);
    await client.query("INSERT INTO products (org_id, product_id, category_id, name, list_price) VALUES ($1, 1, 1, $2, 77.77)", [bobOrg, BOB_PRODUCT]);
    await client.query("INSERT INTO orders (org_id, order_id, order_number, customer_id, order_date) VALUES ($1, 1, $2, 1, '2026-06-15')", [bobOrg, BOB_ORDER]);
    await client.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 3, 77.77)", [bobOrg]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
  return { alice, bob, aliceOrg, bobOrg };
}
