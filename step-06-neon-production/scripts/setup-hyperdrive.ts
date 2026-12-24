// One command for the connector passwords and the Hyperdrive config:
//   npm run db:setup-hyperdrive
//
// 1. dev branch (.env): gives stockroom_connector a new random password and
//    writes its direct connection string into .env as
//    CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE (for cf dev).
// 2. step-06 branch (.env.production): gives stockroom_connector a new random
//    password and creates the Hyperdrive config "learn-mcp-step-06" for it,
//    with query caching disabled (book lesson 19.9).
// 3. Prints the Hyperdrive ID, and nothing else on success.
//
// Secrets: the passwords exist only in this process's memory, in .env (dev)
// and inside Hyperdrive (step-06). They are never printed or logged, and
// every error message is scrubbed of them before it is shown. No temporary
// file is written. A leftover hyperdrive.json from the manual way is deleted
// unread, because it may hold a password.
//
// Safe to run again: if the Hyperdrive config already exists, step 2 is
// skipped (so its password isn't changed under it) and its ID is printed.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { Client } from "pg";
import { assertDirectUrl } from "./migrate.ts";

const ROLE = "stockroom_connector";
const HYPERDRIVE_NAME = "learn-mcp-step-06";
const LOCAL_VAR = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
const STEP_DIR = join(import.meta.dirname, "..");
const DEV_ENV = join(STEP_DIR, ".env");
const PROD_ENV = join(STEP_DIR, ".env.production");
const CF_BIN = join(STEP_DIR, "node_modules", "cf", "bin", "cf");

// Every secret this run handles, so any text can be scrubbed before it is shown.
const secrets: string[] = [];

/** Removes passwords and the user:password part of any connection string. */
function scrub(text: string): string {
  let out = text.replace(/(postgres(?:ql)?:\/\/)[^@\s/]*@/gi, "$1***@");
  for (const secret of secrets) if (secret) out = out.split(secret).join("***");
  return out;
}

class SafeError extends Error {}

/** The owner's connection string for one branch, read from its env file. */
function ownerUrl(file: string): URL {
  if (!existsSync(file)) throw new SafeError(`${file} is missing. Copy .env.example to it first.`);
  const value = parseEnv(readFileSync(file, "utf8")).MIGRATION_DATABASE_URL;
  if (!value) throw new SafeError(`MIGRATION_DATABASE_URL is not set in ${file}.`);
  secrets.push(value);
  const url = new URL(value);
  if (url.password) secrets.push(decodeURIComponent(url.password));
  assertDirectUrl(value);
  return url;
}

function newPassword(): string {
  // 32 random bytes as base64url: letters, digits, - and _ only, so it is safe
  // inside a connection string and a JSON body without escaping.
  const password = randomBytes(32).toString("base64url");
  secrets.push(password);
  return password;
}

/** Sets the connector's password on the branch the owner URL points at. */
async function setConnectorPassword(owner: URL, password: string): Promise<void> {
  const client = new Client({ connectionString: owner.toString() });
  client.on("error", () => {}); // a dropped connection surfaces as a failed query below
  await client.connect();
  try {
    const exists = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [ROLE]);
    if (exists.rowCount === 0) throw new SafeError(`${ROLE} doesn't exist on ${owner.hostname}. Run the migrations first.`);
    await client.query(`ALTER ROLE ${ROLE} WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`);
  } finally {
    await client.end().catch(() => {});
  }
}

/** Replaces (or adds) one KEY=value line in an env file, keeping every other line. */
function setEnvLine(file: string, key: string, value: string): void {
  const text = readFileSync(file, "utf8");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const line = `${key}=${value}`;
  const at = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (at >= 0) lines[at] = line;
  else {
    if (lines.at(-1) === "") lines.pop();
    lines.push(line, "");
  }
  writeFileSync(file, lines.join(eol));
}

/** Runs the Cloudflare CLI without a shell, so nothing lands in shell history. */
function cf(args: string[]): string {
  const result = spawnSync(process.execPath, [CF_BIN, ...args], { cwd: STEP_DIR, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  if (result.status !== 0) {
    const detail = scrub(`${result.stderr ?? ""}\n${result.stdout ?? ""}`).trim().split("\n").slice(-15).join("\n");
    throw new SafeError(`cf ${args.slice(0, 2).join(" ")} failed (exit ${result.status}):\n${detail}`);
  }
  return result.stdout;
}

/** The ID of an existing config with our name, or null. */
function existingHyperdriveId(): string | null {
  const out = cf(["hyperdrive", "list"]);
  const json = out.slice(out.indexOf("["));
  const configs = JSON.parse(json) as { id: string; name: string }[];
  return configs.find((c) => c.name === HYPERDRIVE_NAME)?.id ?? null;
}

async function main(): Promise<void> {
  const devOwner = ownerUrl(DEV_ENV);
  const prodOwner = ownerUrl(PROD_ENV);
  if (devOwner.hostname === prodOwner.hostname) {
    throw new SafeError(".env and .env.production point at the same branch. .env must be dev, .env.production step-06.");
  }

  // The manual way's file may hold a password: delete it without reading it.
  rmSync(join(STEP_DIR, "hyperdrive.json"), { force: true });

  // 1. dev branch: new password, written straight into .env.
  const devPassword = newPassword();
  await setConnectorPassword(devOwner, devPassword);
  const local = new URL(devOwner.toString());
  local.username = ROLE;
  local.password = devPassword;
  secrets.push(local.toString());
  setEnvLine(DEV_ENV, LOCAL_VAR, local.toString());

  // 2. step-06 branch: skip if the config exists, so its password stays valid.
  let id = existingHyperdriveId();
  if (!id) {
    const prodPassword = newPassword();
    await setConnectorPassword(prodOwner, prodPassword);
    const body = JSON.stringify({
      name: HYPERDRIVE_NAME,
      origin: {
        scheme: "postgres",
        host: prodOwner.hostname,
        port: Number(prodOwner.port || 5432),
        database: prodOwner.pathname.replace(/^\//, "") || "neondb",
        user: ROLE,
        password: prodPassword,
      },
      caching: { disabled: true },
    });
    secrets.push(body);
    const out = cf(["hyperdrive", "create", "--body", body]);
    id = /"id"\s*:\s*"([0-9a-f]{32})"/i.exec(out)?.[1] ?? null;
    if (!id) throw new SafeError("cf hyperdrive create succeeded but printed no ID. Run npx cf hyperdrive list to find it.");
  }

  console.log(`Hyperdrive ID: ${id}`);
}

main().catch((error: unknown) => {
  // Only scrubbed text ever reaches the terminal.
  const message = error instanceof Error ? error.message : String(error);
  console.error(scrub(error instanceof SafeError ? message : `Setup failed: ${message}`));
  process.exitCode = 1;
});
