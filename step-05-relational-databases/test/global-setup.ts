// Runs once, in Node, before any test: gets a real Postgres ready and applies
// every file in db/migrations/ to it with the same runner as npm run db:migrate.
// A mock would accept any SQL; a real Postgres catches a wrong statement.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { Client } from "pg";
import { applyMigrations, readMigrationFiles } from "../scripts/migrate";
import { CONTAINER_NAME, LOCAL_PORT, testDatabaseUrl, usesDocker } from "./test-database";

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function startContainer(): void {
  try {
    docker(["info", "--format", "{{.ServerVersion}}"]);
  } catch {
    throw new Error(
      "The tests need a Postgres they own. Start Docker Desktop and run npm test again, " +
        "or set TEST_DATABASE_URL to the direct connection string of a Neon branch made for this run.",
    );
  }
  // A container left over from a run that was stopped half way.
  try {
    docker(["rm", "-f", CONTAINER_NAME]);
  } catch {
    // None left over.
  }
  docker([
    "run", "--detach", "--rm",
    "--name", CONTAINER_NAME,
    "--publish", `127.0.0.1:${LOCAL_PORT}:5432`,
    "--env", "POSTGRES_PASSWORD=test",
    "--env", "POSTGRES_DB=stockroom_test",
    // Data lives in memory: fast, and gone when the container stops.
    "--tmpfs", "/var/lib/postgresql/data",
    // Neon runs Postgres 17 by default, so the tests use the same major version.
    "postgres:17-alpine",
  ]);
}

/** Waits until Postgres accepts connections (the first start takes a few seconds). */
async function connectWithRetry(url: string, timeoutMs = 60_000): Promise<Client> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const client = new Client({ connectionString: url });
    client.on("error", () => {}); // Errors while starting up are expected; we retry.
    try {
      await client.connect();
      await client.query("SELECT 1");
      return client;
    } catch (error) {
      await client.end().catch(() => {});
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

export default async function setup(): Promise<() => void> {
  if (usesDocker()) startContainer();

  const client = await connectWithRetry(testDatabaseUrl());
  try {
    const files = await readMigrationFiles(join(import.meta.dirname, "..", "db", "migrations"));
    await applyMigrations(client, files, () => {});
  } finally {
    await client.end();
  }

  // Teardown: remove the container. A TEST_DATABASE_URL branch is yours to delete.
  return () => {
    if (usesDocker()) docker(["rm", "-f", CONTAINER_NAME]);
  };
}
