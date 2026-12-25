// Which Postgres the tests use. It is always a database the test run owns,
// never your dev or step-07 branch: this file never reads .dev.vars or .env.
//
// A throwaway Postgres 17 container that test/global-setup.ts starts in
// Docker on a fixed local port, migrates from empty and removes. It has the
// same three kinds of role as a Neon branch, so the tests see what production sees:
//
// - SUPERUSER (postgres): sets the container up and, in the query check, runs
//   tool queries with row-level security bypassed. Never used by the Worker.
// - OWNER (stockroom_owner): owns the database and runs db/migrations/, like
//   neondb_owner on Neon. NOBYPASSRLS, so forced row-level security binds it.
// - CONNECTOR (stockroom_connector): made by migration 0005, and the only role
//   the Worker connects as (the HYPERDRIVE binding in vitest.config.ts).
//
// The passwords are test-only and the container listens on 127.0.0.1 only.

// TEST_PG_PORT lets two test runs go at once, each with its own container.
export const LOCAL_PORT = Number(process.env.TEST_PG_PORT ?? 54331);
export const CONTAINER_NAME = `learn-mcp-step-07-test-pg-${LOCAL_PORT}`; // steps 5 and 6 use 54329 and 54330, so all suites can run side by side
const HOST = `127.0.0.1:${LOCAL_PORT}`;

// Two databases, as in production: the shared tables, and one company's own.
export const SHARED_DB = "stockroom_test";
export const DEDICATED_DB = "stockroom_dedicated_test";

export const OWNER_ROLE = "stockroom_owner";
export const CONNECTOR_ROLE = "stockroom_connector";
export const TEST_PASSWORD = "test";

export const superuserUrl = (db = SHARED_DB) => `postgresql://postgres:${TEST_PASSWORD}@${HOST}/${db}`;
export const ownerUrl = (db = SHARED_DB) => `postgresql://${OWNER_ROLE}:${TEST_PASSWORD}@${HOST}/${db}`;
export const connectorUrl = (db = SHARED_DB) => `postgresql://${CONNECTOR_ROLE}:${TEST_PASSWORD}@${HOST}/${db}`;
