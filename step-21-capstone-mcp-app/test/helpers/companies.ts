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

/** A call by a user who says yes when they are asked. */
export async function callTool(user: SignedIn, name: string, args: Record<string, unknown> = {}) {
  const answer = await callOnce(user, name, args);
  const token = answer.structuredContent?.confirmation?.token;
  return token ? callOnce(user, name, { ...args, confirmationToken: token }) : answer;
}

/** One line in the audit log. */
async function insertAudit(client: Client, orgId: string, action: string): Promise<void> {
  await client.query("INSERT INTO audit_log (org_id, user_id, request_id, action, outcome) VALUES ($1, 'someone', $2, $3, 'ok')", [orgId, crypto.randomUUID(), action]);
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
