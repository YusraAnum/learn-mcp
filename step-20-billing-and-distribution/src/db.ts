// The only file in the Worker that talks to Neon, and the tenant router: the
// one place that turns a company into a database connection. Tools never
// import pg and never learn which database they are using: they call
// forTenant() with the request's tenant context and a function that runs
// fixed, parameterized SQL.
//
// - Shared-tier companies use the HYPERDRIVE binding (shared tables).
// - An enterprise company uses its own binding, to its own database.
// Both get the same transaction and the same row-level security, so a routing
// mistake shows an empty company, never someone else's.
//
// Every call is one transaction that:
//   BEGIN [READ ONLY]
//   SELECT set_config('app.tenant_id', $1, true)      -- the company, as a parameter
//   SELECT set_config('statement_timeout', '3000', true)
//   ... the tool's queries ...
//   COMMIT
// The `true` makes both settings last for this transaction only (book lesson
// 19.9). The connection goes back to Hyperdrive's pool afterwards, and the
// next request on it starts with no company set, so a forgotten company
// fails closed (row-level security shows no rows) instead of leaking the last one.
//
// Why a new Client per call: a Worker must not keep state in memory between
// requests. With Hyperdrive that is cheap: the Client talks to Hyperdrive,
// which keeps the real connections to Neon open and reuses them.
import { env } from "cloudflare:workers";
import { Client, type QueryResultRow } from "pg";
import type { Plan } from "./billing/plans";
import { inSpan, whose } from "./observability/spans";

/** What a tool may do inside its transaction: run one query at a time. */
export interface Db {
  query<Row extends QueryResultRow>(sql: string, params?: unknown[]): Promise<Row[]>;
}

/** Where a company's data lives, and what it pays for. */
export interface Placement {
  plan: Plan;
  tier: "shared" | "enterprise";
  /** The name of the Hyperdrive binding, never a connection string. */
  database: string;
}

/** What forTenant needs from the tenant context (src/tenant/context.ts). */
export interface TenantRoute {
  orgId: string;
  database: string;
}

const SHARED_DATABASE = "HYPERDRIVE";
const DATABASE_BINDING = /^HYPERDRIVE(_[A-Z0-9_]+)?$/;

/** Thrown when the database doesn't answer in time, so tools can say "try again". */
export class DatabaseUnavailableError extends Error {
  constructor() {
    super("The sales database did not answer in time. It may be waking up; try again in a few seconds.");
    this.name = "DatabaseUnavailableError";
  }
}

// 19.17: a sleeping Neon compute takes a moment to wake, but a tool call must
// not hang. 5 s to connect, 3 s per statement.
const CONNECT_TIMEOUT_MS = 5_000;
const STATEMENT_TIMEOUT_MS = "3000";

/** The router's last step: a binding name becomes a connection. Never falls back to another database. */
function connectionString(binding: string): string {
  const hyperdrive = DATABASE_BINDING.test(binding)
    ? (env as unknown as Record<string, Hyperdrive | undefined>)[binding]
    : undefined;
  if (!hyperdrive?.connectionString) {
    // Fail with a message that says what to fix, not an opaque driver error.
    throw new Error(`The ${binding} binding is missing. Check cloudflare.config.ts and the tenants table.`);
  }
  return hyperdrive.connectionString;
}

/**
 * Looks up which database holds a company's data. The map lives in the shared
 * database, under the same row-level security, so a company can only ever read
 * its own row. No row means the shared tables. The plan is read here too: every
 * call needs both, and one trip to the database is faster than two.
 */
export async function readPlacement(orgId: string): Promise<Placement> {
  const [row] = await inTransaction({ orgId, database: SHARED_DATABASE }, false, (db) =>
    db.query<Placement>(
      `SELECT coalesce(t.tier, 'shared') AS tier, coalesce(t.database_binding, $2) AS database, coalesce(b.plan, 'free') AS plan
       FROM (SELECT $1::text AS org_id) me
       LEFT JOIN tenants t ON t.org_id = me.org_id
       LEFT JOIN company_billing b ON b.org_id = me.org_id`,
      [orgId, SHARED_DATABASE],
    ),
  );
  return row;
}

/** Plans and payments are in the shared database for every company, wherever its sales are. */
export function forBilling<T>(orgId: string, work: (db: Db) => Promise<T>, options: { write?: boolean } = {}): Promise<T> {
  return inTransaction({ orgId, database: SHARED_DATABASE }, options.write ?? false, work);
}

/**
 * Whose payment page or subscription is this? The one question asked before a
 * company is known, because Stripe's messages come with nobody signed in. The
 * database function answers for one exact ID and nothing else (migration 0017).
 * The company set here is a name nobody has, so no table shows a row.
 */
export async function findStripeCompany(stripeId: string): Promise<string | null> {
  const [row] = await inTransaction({ orgId: "nobody:stripe", database: SHARED_DATABASE }, false, (db) =>
    db.query<{ org: string | null }>("SELECT company_for_stripe_id($1) AS org", [stripeId]),
  );
  return row.org;
}

/**
 * Logs a database problem: the error's name and SQLSTATE code only. Never the
 * message or detail (Postgres puts row values there, e.g. "Key (email)=(...)"),
 * the SQL parameters or the connection string (book lesson 19.10).
 */
function logDbError(event: string, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  const code = (err as { code?: string }).code;
  console.error(JSON.stringify({ event, error: err.name, code }));
}

/** True for errors that mean "the database is slow or asleep", not "the query is wrong". */
function isUnavailable(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  const message = error instanceof Error ? error.message : "";
  // 57014 query_canceled (statement_timeout); 57P01..57P03 shutdown / cannot connect now.
  return code === "57014" || code === "57P01" || code === "57P03" || /timeout|ECONNRESET|ECONNREFUSED/i.test(message);
}

/**
 * Runs `work` as one company, in one transaction, on a fresh connection that
 * is always closed afterwards. `write: false` (the default) opens the
 * transaction READ ONLY, so even a bug in a read tool can't change data.
 */
export async function forTenant<T>(
  tenant: TenantRoute,
  work: (db: Db) => Promise<T>,
  options: { write?: boolean } = {},
): Promise<T> {
  // Shows which database each company's queries reached (in the Worker's logs).
  // The binding's name only: never a host, a query or a row.
  console.log(JSON.stringify({ event: "db_route", org: tenant.orgId, database: tenant.database }));
  return inTransaction(tenant, options.write ?? false, work);
}

/** One span per transaction, so a trace shows the database's part of a call. The binding's name only, no SQL. */
function inTransaction<T>(tenant: TenantRoute, write: boolean, work: (db: Db) => Promise<T>): Promise<T> {
  let queries = 0;
  return inSpan("db transaction", { ...whose(tenant), "db.binding": tenant.database, "db.write": write }, async (add) => {
    try {
      return await transaction(tenant, write, (db) =>
        work({ query: (sql, params) => (queries++, db.query(sql, params)) }));
    } finally {
      add({ "db.queries": queries });
    }
  });
}

async function transaction<T>(tenant: TenantRoute, write: boolean, work: (db: Db) => Promise<T>): Promise<T> {
  if (!tenant.orgId) throw new Error("A transaction needs the verified company.");
  const client = new Client({ connectionString: connectionString(tenant.database), connectionTimeoutMillis: CONNECT_TIMEOUT_MS });

  // Without a listener, an 'error' event (a dropped connection) is an
  // unhandled error that crashes the request. With one, it is logged, and the
  // query that was waiting fails normally so the tool can return a clear error.
  // Closing a Workers socket stops its pending read, which also arrives here as
  // an error, on every call. The work is done by then, so it isn't logged:
  // it would bury the real dropped connections.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) logDbError("db_connection_error", error);
  });

  try {
    await client.connect();
  } catch (error) {
    logDbError("db_connect_error", error);
    await client.end().catch(() => {});
    throw new DatabaseUnavailableError();
  }

  try {
    await client.query(write ? "BEGIN READ WRITE" : "BEGIN READ ONLY");
    // iterative_scan: a vector index is shared by every company, so a search must
    // keep going until it has enough rows of THIS company (migration 0009).
    await client.query(
      "SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true), set_config('hnsw.iterative_scan', 'strict_order', true)",
      [tenant.orgId, STATEMENT_TIMEOUT_MS],
    );
    const db: Db = {
      query: async <Row extends QueryResultRow>(sql: string, params: unknown[] = []) =>
        (await client.query<Row>(sql, params)).rows,
    };
    const result = await work(db);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    // The connection may already be broken, so a failed ROLLBACK is ignored:
    // closing the connection discards the transaction anyway.
    await client.query("ROLLBACK").catch(() => {});
    if (isUnavailable(error)) {
      logDbError("db_unavailable", error);
      throw new DatabaseUnavailableError();
    }
    throw error;
  } finally {
    closing = true;
    await client.end().catch((error) => logDbError("db_close_error", error));
  }
}
