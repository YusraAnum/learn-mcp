// Which Postgres the tests use. It is always a database the test run owns,
// never your dev or step-06 branch: this file never reads .dev.vars or .env.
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

export const CONTAINER_NAME = "learn-mcp-step-06-test-pg";
export const LOCAL_PORT = 54330; // step 5 uses 54329, so both suites can run side by side
const HOST = `127.0.0.1:${LOCAL_PORT}/stockroom_test`;

export const OWNER_ROLE = "stockroom_owner";
export const CONNECTOR_ROLE = "stockroom_connector";
export const TEST_PASSWORD = "test";

export const superuserUrl = () => `postgresql://postgres:${TEST_PASSWORD}@${HOST}`;
export const ownerUrl = () => `postgresql://${OWNER_ROLE}:${TEST_PASSWORD}@${HOST}`;
export const connectorUrl = () => `postgresql://${CONNECTOR_ROLE}:${TEST_PASSWORD}@${HOST}`;
