// Gives stockroom_connector a new random password on one Neon branch, and
// prints it ONCE, in your own terminal. Run it yourself, never through Claude:
//   npm run db:connector-password        the dev branch (.env)
//   npm run db:connector-password:prod   the step-07 branch (.env.production)
//
// Why a script: the role is made in SQL (migration 0005) so it has no
// BYPASSRLS, and a SQL-made role gets its password from SQL too. The password
// is never written to a file, a migration or a chat. You copy it from this
// terminal into:
// - .env, as part of CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE (dev branch), or
// - hyperdrive.json, for npx cf hyperdrive create (step-07 branch), then delete that file.
// Running it again replaces the password; update wherever you used the old one.
import { randomBytes } from "node:crypto";
import { Client } from "pg";
// The .ts extension is required: Node runs this file directly (type
// stripping), and Node's ESM loader doesn't guess file extensions.
import { assertDirectUrl } from "./migrate.ts";

const ROLE = "stockroom_connector";

async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error("MIGRATION_DATABASE_URL is not set. Copy .env.example to .env (or .env.production) and fill it in.");
  assertDirectUrl(url);

  // 32 random bytes, base64url: about 256 bits, far above Neon's minimum, and
  // only letters, digits, - and _, so it is safe inside a connection string.
  const password = randomBytes(32).toString("base64url");

  const client = new Client({ connectionString: url });
  client.on("error", (error) => console.error(`Connection error: ${error.message}`));
  await client.connect();
  try {
    const exists = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [ROLE]);
    if (exists.rowCount === 0) throw new Error(`${ROLE} doesn't exist on this branch yet. Run the migrations first.`);
    // ALTER ROLE can't take a $1 parameter, so the value is quoted with the
    // driver's escapeLiteral. It is base64url anyway, so it has no quotes.
    await client.query(`ALTER ROLE ${ROLE} WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`);

    const target = new URL(url);
    const direct = new URL(url);
    direct.username = ROLE;
    direct.password = password;
    console.log(`Database: ${target.hostname}${target.pathname}`);
    console.log(`New password set for ${ROLE}. It is shown once; copy what you need now.\n`);
    console.log(`Password:\n${password}\n`);
    console.log(`Direct connection string as ${ROLE} (for .env on the dev branch):\n${direct.toString()}\n`);
    console.log("Don't paste either into a chat, a commit or cloudflare.config.ts.");
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
