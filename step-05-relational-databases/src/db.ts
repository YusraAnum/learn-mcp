// The only file in the Worker that talks to Neon. Tools never import pg:
// they call readOnly() with a function that runs fixed, parameterized SQL.
//
// Why a new Client per call, and no Pool: a Worker must not keep state in
// memory between requests (a connection opened for one request can't be
// reused by the next). Opening a TCP + TLS connection to Neon on every call
// is slow, which is the problem Hyperdrive solves in step 6; the code here
// stays the same apart from where the connection string comes from.
import { env } from "cloudflare:workers";
import { Client, type QueryResultRow } from "pg";

/** What a tool may do with the connection: run one query at a time. */
export interface Db {
  query<Row extends QueryResultRow>(sql: string, params?: unknown[]): Promise<Row[]>;
}

/** The connection string, from .dev.vars locally or the deployed secret. */
function databaseUrl(): string {
  const url = (env as { DATABASE_URL?: string }).DATABASE_URL;
  if (!url) {
    // Fail with a message that says what to fix, not an opaque driver error.
    throw new Error("DATABASE_URL is not set. Add it to .dev.vars locally, or set the secret when deployed.");
  }
  return url;
}

/** Logs a database problem: the error's name, code and message, never the SQL parameters or the URL. */
function logDbError(event: string, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  const code = (err as { code?: string }).code;
  console.error(JSON.stringify({ event, error: err.name, code, message: err.message }));
}

/**
 * Runs `work` inside a READ ONLY transaction on a fresh connection, then
 * always closes the connection. READ ONLY means Postgres itself refuses any
 * INSERT, UPDATE, DELETE or DDL, so even a bug in a read tool can't change data.
 */
export async function readOnly<T>(work: (db: Db) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: databaseUrl() });

  // Without a listener, an 'error' event (Neon closing an idle connection,
  // a network drop) is an unhandled error that crashes the whole request.
  // With one, it is logged, and the query that was waiting fails normally,
  // so the tool can return a clear, recoverable error.
  client.on("error", (error) => logDbError("db_connection_error", error));

  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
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
    throw error;
  } finally {
    await client.end().catch((error) => logDbError("db_close_error", error));
  }
}
