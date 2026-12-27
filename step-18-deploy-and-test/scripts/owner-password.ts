// Gives staging its own database owner password:
//   npm run db:owner-password:staging
//
// Neon copies the owner's password when it makes a branch, so two branches of one
// project start with the same one. Then staging's leaked password would also open
// production. This sets a new random password on each staging branch, tries it,
// and writes it into .env.staging. Production is never touched, and nothing is
// printed but the host name. The Worker doesn't use this login, so it notices nothing.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { Client } from "pg";
import { assertDirectUrl } from "./migrate.ts";

const FILE = join(import.meta.dirname, "..", ".env.staging");

/** Opens a connection, runs one statement and closes it again. */
async function run(url: string, sql: (client: Client) => string): Promise<void> {
  const client = new Client({ connectionString: url });
  client.on("error", () => {}); // a dropped connection fails the query below
  await client.connect();
  try {
    await client.query(sql(client));
  } finally {
    await client.end().catch(() => {});
  }
}

async function main(): Promise<void> {
  const names = Object.entries(parseEnv(readFileSync(FILE, "utf8"))).filter(([name, value]) => name.startsWith("MIGRATION_DATABASE_URL") && value);
  for (const [name, old] of names as [string, string][]) {
    assertDirectUrl(old);
    const next = new URL(old);
    next.password = randomBytes(32).toString("base64url"); // safe in a connection string as it is
    await run(old, (client) => `ALTER ROLE ${client.escapeIdentifier(next.username)} WITH PASSWORD ${client.escapeLiteral(next.password)}`);
    await run(next.toString(), () => "SELECT 1");
    // One line at a time, so a failure at the second branch can't lose the first password.
    const text = readFileSync(FILE, "utf8");
    writeFileSync(FILE, text.split("\n").map((line) => (line.startsWith(`${name}=`) ? `${name}=${next}` : line)).join("\n"));
    console.log(`${next.hostname}: new owner password set, tried and saved in .env.staging`);
  }
}

main().catch((error: unknown) => {
  // A driver's message can hold the connection string, so only its code is shown.
  console.error(`Stopped (${(error as { code?: string }).code ?? "no code"}). If a password was changed but not saved, reset it in the Neon console.`);
  process.exitCode = 1;
});
