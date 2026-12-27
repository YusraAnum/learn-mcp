// Runs once, in Node, before any test: starts a throwaway Postgres 17 in
// Docker, gives it the same roles a Neon branch has, and applies every file in
// db/migrations/ as the OWNER, with the same runner as npm run db:migrate.
// A mock would accept any SQL; a real Postgres catches a wrong statement, a
// missing grant or a policy that lets a row through.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { Client } from "pg";
import { applyMigrations, readMigrationFiles } from "../scripts/migrate";
import {
  CONNECTOR_ROLE,
  CONTAINER_NAME,
  DEDICATED_DB,
  LOCAL_PORT,
  OWNER_ROLE,
  SHARED_DB,
  TEST_PASSWORD,
  ownerUrl,
  superuserUrl,
} from "./test-database";

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function startContainer(): void {
  try {
    docker(["info", "--format", "{{.ServerVersion}}"]);
  } catch {
    throw new Error("The tests need a Postgres they own. Start Docker Desktop and run npm test again.");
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
    "--env", `POSTGRES_PASSWORD=${TEST_PASSWORD}`,
    "--env", `POSTGRES_DB=${SHARED_DB}`,
    // Data lives in memory: fast, and gone when the container stops.
    "--tmpfs", "/var/lib/postgresql/data",
    // The Neon branches run Postgres 18, one major version newer than these tests.
    // This image is Postgres 17 plus pgvector 0.8.7, the version Neon has.
    "pgvector/pgvector:0.8.7-pg17",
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
  startContainer();

  // 1. As the superuser: an owner like Neon's neondb_owner. It owns the
  //    database (so it may create schemas and tables) and may create roles
  //    (migration 0005 makes the connector), but it is not a superuser and
  //    has NOBYPASSRLS, so FORCE ROW LEVEL SECURITY applies to it.
  const admin = await connectWithRetry(superuserUrl());
  try {
    await admin.query(
      `CREATE ROLE ${OWNER_ROLE} LOGIN PASSWORD '${TEST_PASSWORD}' NOSUPERUSER NOBYPASSRLS CREATEROLE`,
    );
    await admin.query(`ALTER DATABASE ${SHARED_DB} OWNER TO ${OWNER_ROLE}`);
    await admin.query(`CREATE DATABASE ${DEDICATED_DB} OWNER ${OWNER_ROLE}`);
    // Neon lets neondb_owner run CREATE EXTENSION vector. Plain Postgres asks
    // for a superuser, so it is made here and migration 0008 finds it there.
    await admin.query("CREATE EXTENSION vector");
    const dedicatedAdmin = await connectWithRetry(superuserUrl(DEDICATED_DB));
    try {
      await dedicatedAdmin.query("CREATE EXTENSION vector");
    } finally {
      await dedicatedAdmin.end();
    }
  } finally {
    await admin.end();
  }

  // 2. As the owner: every migration, exactly as npm run db:migrate runs them.
  //    The shared database first, then the dedicated one: the same files.
  const files = await readMigrationFiles(join(import.meta.dirname, "..", "db", "migrations"));
  const dedicated = await connectWithRetry(ownerUrl(DEDICATED_DB));
  const owner = await connectWithRetry(ownerUrl());
  try {
    await applyMigrations(owner, files, () => {});
    await applyMigrations(dedicated, files, () => {});
    // 3. The connector's test-only password, set the way
    //    npm run db:connector-password sets the real one.
    await owner.query(`ALTER ROLE ${CONNECTOR_ROLE} PASSWORD '${TEST_PASSWORD}'`);
  } finally {
    await owner.end();
    await dedicated.end();
  }

  // Teardown: remove the container and everything in it.
  return () => {
    docker(["rm", "-f", CONTAINER_NAME]);
  };
}
