// The only file in the Worker that talks to Neon, and forTenant() is the only
// thing it exports. Tools never import pg: they call forTenant() with the
// verified company and a function that runs fixed, parameterized SQL.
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

/** What a tool may do inside its transaction: run one query at a time. */
export interface Db {
  query<Row extends QueryResultRow>(sql: string, params?: unknown[]): Promise<Row[]>;
}

/** The company the transaction acts for. Only ever built from the verified token. */
export interface TenantContext {
  orgId: string;
}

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

function connectionString(): string {
  const hyperdrive = (env as { HYPERDRIVE?: Hyperdrive }).HYPERDRIVE;
  if (!hyperdrive) {
    // Fail with a message that says what to fix, not an opaque driver error.
    throw new Error("The HYPERDRIVE binding is missing. Check cloudflare.config.ts.");
  }
  return hyperdrive.connectionString;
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
  tenant: TenantContext,
  work: (db: Db) => Promise<T>,
  options: { write?: boolean } = {},
): Promise<T> {
  if (!tenant.orgId) throw new Error("forTenant needs the verified company.");
  const client = new Client({ connectionString: connectionString(), connectionTimeoutMillis: CONNECT_TIMEOUT_MS });

  // Without a listener, an 'error' event (a dropped connection) is an
  // unhandled error that crashes the request. With one, it is logged, and the
  // query that was waiting fails normally so the tool can return a clear error.
  client.on("error", (error) => logDbError("db_connection_error", error));

  try {
    await client.connect();
  } catch (error) {
    logDbError("db_connect_error", error);
    await client.end().catch(() => {});
    throw new DatabaseUnavailableError();
  }

  try {
    await client.query(options.write ? "BEGIN READ WRITE" : "BEGIN READ ONLY");
    await client.query(
      "SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)",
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
    await client.end().catch((error) => logDbError("db_close_error", error));
  }
}
