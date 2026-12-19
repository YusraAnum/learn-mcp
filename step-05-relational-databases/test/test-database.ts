// Which Postgres the tests use. It is always a database the test run owns,
// never your dev or step-05 branch: this file never reads .dev.vars or .env.
//
// - By default: a throwaway Postgres 17 container that test/global-setup.ts
//   starts in Docker on a fixed local port, migrates from empty and removes.
// - Or: TEST_DATABASE_URL, if you set it yourself, for example to the direct
//   connection string of a Neon branch you made for this one test run.

export const CONTAINER_NAME = "learn-mcp-step-05-test-pg";
export const LOCAL_PORT = 54329;
const LOCAL_URL = `postgresql://postgres:test@127.0.0.1:${LOCAL_PORT}/stockroom_test`;

export function testDatabaseUrl(): string {
  return process.env.TEST_DATABASE_URL || LOCAL_URL;
}

/** True when the tests start and own a local Docker container. */
export function usesDocker(): boolean {
  return !process.env.TEST_DATABASE_URL;
}
