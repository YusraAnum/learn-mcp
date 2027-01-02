// Two real companies for the isolation tests. Alice's and Bob's each get one row
// in every table, and Bob's carries a marker, so any leak of Bob's data into
// Alice's answers is easy to spot. The rows are written by the OWNER, which (like
// any role) must set the company: row-level security is forced on these tables.
import { env } from "cloudflare:test";
import { Client } from "pg";
import { rpc, signUpAndConnect, type SignedIn } from "./mcp-client";

const testEnv = env as unknown as { TEST_OWNER_URL: string; TEST_DEDICATED_OWNER_URL: string };

/** An action in Bob's audit log: a word that appears nowhere else. */
export const MARKER = "bob_marker";

export interface TwoCompanies {
  alice: SignedIn;
  bob: SignedIn;
  aliceOrg: string;
  bobOrg: string;
}

/** One call, as it is. A tool that asks for a confirmation answers with its question. */
export async function callOnce(user: SignedIn, name: string, args: Record<string, unknown> = {}) {
  return rpc(user.token, "tools/call", { name, arguments: args });
}

/** A call by a user who taps the button on the card when they are asked. */
export async function callTool(user: SignedIn, name: string, args: Record<string, unknown> = {}) {
  const answer = await callOnce(user, name, args);
  const token = answer._meta?.confirmation?.token;
  return token ? callOnce(user, name, { ...args, confirmationToken: token }) : answer;
}

/** One line in the audit log. */
async function insertAudit(client: Client, orgId: string, action: string): Promise<void> {
  await client.query("INSERT INTO audit_log (org_id, user_id, request_id, action, outcome) VALUES ($1, 'someone', $2, $3, 'ok')", [orgId, crypto.randomUUID(), action]);
}

/**
 * One row in each stock table, named after `name`: a supplier, a product with
 * 10 in stock, order 1 (waiting) and request 1 (pending, 2 damaged).
 */
export async function insertStock(client: Client, orgId: string, name: string): Promise<void> {
  const { rows: [{ id: supplier }] } = await client.query("INSERT INTO suppliers (org_id, name, phone) VALUES ($1, $2, '0300 1234567') RETURNING supplier_id AS id", [orgId, `${name} supplier`]);
  const { rows: [{ id: product }] } = await client.query("INSERT INTO products (org_id, name, unit, reorder_level, supplier_id) VALUES ($1, $2, 'packets', 45, $3) RETURNING product_id AS id", [orgId, `${name} product`, supplier]);
  await client.query("INSERT INTO purchase_orders (org_id, order_number, supplier_id, ordered_on, created_by) VALUES ($1, 1, $2, '2026-12-01', 'someone')", [orgId, supplier]);
  await client.query("INSERT INTO purchase_order_items (org_id, order_number, product_id, quantity) VALUES ($1, 1, $2, 30)", [orgId, product]);
  await client.query("INSERT INTO stock_requests (org_id, request_number, product_id, kind, quantity, happened_on, reason, requested_by) VALUES ($1, 1, $2, 'damaged', -2, '2026-12-01', $3, 'someone')", [orgId, product, `${name} reason`]);
  await client.query("INSERT INTO stock_movements (org_id, product_id, kind, quantity, happened_on, reason, entered_by) VALUES ($1, $2, 'received', 10, '2026-12-01', $3, 'someone')", [orgId, product, `${name} reason`]);
  await client.query("INSERT INTO reorder_changes (org_id, product_id, reorder_level, delivery_days, changed_by) VALUES ($1, $2, 45, 2, 'someone')", [orgId, product]);
  await client.query("INSERT INTO buffer_changes (org_id, buffer_days, changed_by) VALUES ($1, 4, 'someone')", [orgId]);
  await client.query("INSERT INTO alerts (org_id, alert_number, kind, product_id) VALUES ($1, 1, 'stock_low', $2)", [orgId, product]);
}

/** A second person in `boss`'s company, connected to it. */
export async function colleagueOf(boss: SignedIn, role: "member" | "admin", name = "Helper"): Promise<SignedIn> {
  const person = await signUpAndConnect(undefined, { name });
  await (env as unknown as { AUTH_DB: D1Database }).AUTH_DB.prepare('INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), boss.orgId, person.userId, role, new Date().toISOString())
    .run();
  const { auth } = await import("../../src/auth/auth");
  const claims = JSON.parse(atob(person.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  return { ...person, orgId: boss.orgId, token: (await auth.api.signJWT({ body: { payload: { ...claims, org_id: boss.orgId } } })).token };
}

/** What forTenant needs for a company on the shared tables. */
export const shared = (orgId: string) => ({ orgId, database: "HYPERDRIVE" });
/** ... and for the one company with its own database. */
export const dedicated = (orgId: string) => ({ orgId, database: "HYPERDRIVE_ENTERPRISE" });

export async function ownerClient(database: "shared" | "dedicated" = "shared"): Promise<Client> {
  const client = new Client({ connectionString: database === "shared" ? testEnv.TEST_OWNER_URL : testEnv.TEST_DEDICATED_OWNER_URL });
  client.on("error", () => {});
  await client.connect();
  return client;
}

/** One row in every table, so a leak is easy to spot. */
export async function insertRows(client: Client, orgId: string, action: string): Promise<void> {
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await insertAudit(client, orgId, action);
    await client.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'shared', 'HYPERDRIVE')", [orgId]);
    await insertStock(client, orgId, action);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

export async function setUpTwoCompanies(): Promise<TwoCompanies> {
  const [alice, bob] = [await signUpAndConnect(), await signUpAndConnect()];
  const client = await ownerClient();
  try {
    await insertRows(client, alice.orgId, "alice_marker");
    await insertRows(client, bob.orgId, MARKER);
  } finally {
    await client.end();
  }
  return { alice, bob, aliceOrg: alice.orgId, bobOrg: bob.orgId };
}
