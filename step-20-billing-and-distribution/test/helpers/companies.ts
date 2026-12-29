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
import { toVector } from "../../src/search/embedder";
import { testEmbedder } from "../../src/search/test-embedder";
import { modernRpc, rpc, signUpAndConnect, type SignedIn } from "./mcp-client";

const testEnv = env as unknown as { TEST_OWNER_URL: string; TEST_DEDICATED_OWNER_URL: string };

export const MARKER = "BOB-MARKER";
export const BOB_EMAIL = "bob-marker@bob-company.example";
export const BOB_PRODUCT = `${MARKER} Product`;
export const BOB_ORDER = `${MARKER}-0001`;

/** One policy with one rule, embedded as the Worker's test embedder would. */
export async function insertPolicy(client: Client, orgId: string, documentId: string, content: string): Promise<void> {
  await client.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)", [orgId, documentId, content]);
  const [embedding] = await testEmbedder.embed([content]);
  await client.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     VALUES ($1, $2, 1, $3, $4::vector, $5)`,
    [orgId, documentId, content, toVector(embedding), testEmbedder.model],
  );
}

/** One import of one row, which failed. */
async function insertFailedImport(client: Client, orgId: string, reason: string): Promise<void> {
  const importId = crypto.randomUUID();
  await client.query("INSERT INTO imports (org_id, import_id, created_by, file_hash, total_rows) VALUES ($1, $2, 'someone', 'hash', 1)", [orgId, importId]);
  await client.query("INSERT INTO import_failures (org_id, import_id, row_number, reason) VALUES ($1, $2, 2, $3)", [orgId, importId, reason]);
}

/** One old report, which failed. */
async function insertReport(client: Client, orgId: string, reason: string): Promise<void> {
  await client.query("INSERT INTO reports (org_id, report_id, created_by, from_date, to_date, status, reason) VALUES ($1, $2, 'someone', '2001-01-01', '2001-12-31', 'failed', $3)", [orgId, crypto.randomUUID(), reason]);
}

/** One old event. */
async function insertEvent(client: Client, orgId: string, customer: string): Promise<void> {
  await client.query(
    `INSERT INTO events (org_id, position, event_id, name, event_key, data, caused_by, request_id, published_at)
     VALUES ($1, 1, $2, 'order.created', 'order.created:old', $3, 'someone', $4, now())`,
    [orgId, `evt_${crypto.randomUUID().replaceAll("-", "")}`, JSON.stringify({ orderId: "OLD-1", total: 1, customer }), crypto.randomUUID()],
  );
}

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

/** A call by a user who says yes when they are asked. */
export async function callTool(user: SignedIn, name: string, args: Record<string, unknown> = {}) {
  const answer = await callOnce(user, name, args);
  const token = answer.structuredContent?.confirmation?.token;
  return token ? callOnce(user, name, { ...args, confirmationToken: token }) : answer;
}

/** Asks for a report as a task, and says yes to the first question, what a long one costs. */
export async function askForTask(user: SignedIn, range: object, capabilities?: Record<string, unknown>) {
  const call = (extra: object = {}) => modernRpc(user.token, "tools/call", { name: "generate_sales_report", arguments: range, ...extra }, capabilities);
  const first = await call();
  const token = first.result?.structuredContent?.confirmation?.token;
  if (token) return modernRpc(user.token, "tools/call", { name: "generate_sales_report", arguments: { ...range, confirmationToken: token } }, capabilities);
  if (first.result?.resultType !== "input_required") return first;
  return call({ requestState: first.result.requestState, inputResponses: { confirm: { action: "accept", content: { confirm: "build" } } } });
}

/** One line in the audit log. */
async function insertAudit(client: Client, orgId: string, action: string): Promise<void> {
  await client.query("INSERT INTO audit_log (org_id, user_id, request_id, action, outcome) VALUES ($1, 'someone', $2, $3, 'ok')", [orgId, crypto.randomUUID(), action]);
}

/** One payment page and one message from Stripe. The plan itself is there since the sign-up. */
async function insertPayment(client: Client, orgId: string): Promise<void> {
  await client.query("INSERT INTO checkout_sessions (org_id, session_id, plan, created_by, expires_at, completed_at) VALUES ($1, $2, 'team', 'someone', now(), now())", [orgId, `cs_test_${orgId}`]);
  await client.query("INSERT INTO stripe_events (org_id, event_id, type, happened_at, outcome) VALUES ($1, $2, 'checkout.session.completed', now(), 'applied')", [orgId, `evt_${orgId}`]);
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

/** One row in every table, every name marked, so a leak is easy to spot. */
export async function insertMarkedCompany(client: Client, orgId: string): Promise<void> {
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query("INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, $2)", [orgId, `${MARKER} Category`]);
    await client.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, $2, $3, $4)", [
      orgId,
      `${MARKER} Customer`,
      BOB_EMAIL,
      `${MARKER} City`,
    ]);
    const description = `${MARKER} thing`;
    const [embedding] = await testEmbedder.embed([description]);
    await client.query(
      `INSERT INTO products (org_id, product_id, category_id, name, list_price, description, description_embedding, description_embedding_model)
       VALUES ($1, 1, 1, $2, 77.77, $3, $4::vector, $5)`,
      [orgId, BOB_PRODUCT, description, toVector(embedding), testEmbedder.model],
    );
    await client.query("INSERT INTO orders (org_id, order_id, order_number, customer_id, order_date) VALUES ($1, 1, $2, 1, '2026-06-15')", [orgId, BOB_ORDER]);
    await client.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 3, 77.77)", [orgId]);
    await client.query("INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold) VALUES ($1, 'XXX', 7, 777.77)", [orgId]);
    await client.query("INSERT INTO company_playbooks (org_id, monthly_sales_target, sign_off_steps) VALUES ($1, 77777, $2)", [orgId, JSON.stringify([`${MARKER} step`])]);
    await insertPolicy(client, orgId, "discounts", `${MARKER} rule`);
    await insertFailedImport(client, orgId, `${MARKER} reason`);
    await insertReport(client, orgId, `${MARKER} reason`);
    await insertEvent(client, orgId, `${MARKER} Customer`);
    await insertAudit(client, orgId, "bob_marker");
    await insertPayment(client, orgId);
    await client.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'shared', 'HYPERDRIVE')", [orgId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

export async function setUpTwoCompanies(): Promise<TwoCompanies> {
  const alice = await signUpAndConnect();
  const bob = await signUpAndConnect();
  const aliceOrg = (await callTool(alice, "whoami")).structuredContent.orgId as string;
  const bobOrg = (await callTool(bob, "whoami")).structuredContent.orgId as string;

  const client = await ownerClient();
  try {
    await seedCompany(client, aliceOrg);
    await insertMarkedCompany(client, bobOrg);
    // Every table needs a row for Alice too: the matrix's positive control.
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [aliceOrg]);
    await client.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'shared', 'HYPERDRIVE')", [aliceOrg]);
    await client.query("INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold) VALUES ($1, 'USD', 1, 500)", [aliceOrg]);
    await client.query("INSERT INTO company_playbooks (org_id, monthly_sales_target) VALUES ($1, 3000)", [aliceOrg]);
    await insertPolicy(client, aliceOrg, "discounts", "Alice's rule");
    await insertFailedImport(client, aliceOrg, "Alice's reason");
    await insertReport(client, aliceOrg, "Alice's reason");
    await insertEvent(client, aliceOrg, "Alice's customer");
    await insertAudit(client, aliceOrg, "alice_marker");
    await insertPayment(client, aliceOrg);
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
  return { alice, bob, aliceOrg, bobOrg };
}
