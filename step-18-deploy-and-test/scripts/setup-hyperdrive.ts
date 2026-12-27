// One command for the connector passwords and the Hyperdrive configs, for the
// shared database and every dedicated one:
//   npm run db:setup-hyperdrive -- staging      (or production)
//
// 1. Development (.env): gives stockroom_connector a new random password in
//    each database and writes its direct connection string into .env as
//    CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<binding> (for cf dev).
// 2. Staging (.env.staging) or production (.env.production): for each database without a Hyperdrive
//    config, a new random password and a config with query caching disabled
//    (book lesson 19.9): "learn-mcp-step-18" for the shared database,
//    "learn-mcp-step-18-enterprise" for HYPERDRIVE_ENTERPRISE, and so on.
// 3. Prints each binding's Hyperdrive ID, and nothing else on success.
//
// Secrets: the passwords exist only in this process's memory, in .env
// (development) and inside Hyperdrive (production). They are never printed or
// logged, and every error message is scrubbed of them before it is shown.
// They reach the Cloudflare CLI through stdin, not as arguments, because any
// program running as you can read another process's command line.
//
// Safe to run again: a Hyperdrive config that already exists is left alone (so
// its password isn't changed under it) and its ID is printed.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { Client } from "pg";
import { environments } from "../environments.ts";
import { SHARED_BINDING, tenantDatabases } from "./tenant-databases.ts";

const ROLE = "stockroom_connector";
const LOCAL_VAR = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_";
const STEP_DIR = join(import.meta.dirname, "..");
const DEV_ENV = join(STEP_DIR, ".env");
const TARGET = process.argv[2];
const fileOf = (name: string) => join(STEP_DIR, `.env.${name}`);
const CF_BIN = join(STEP_DIR, "node_modules", "cf", "bin", "cf");
const CF_TIMEOUT_MS = 60_000; // a call normally takes about 3 seconds

// cf takes a request body only as an argument (--body). So Node starts with
// this fixed text, which holds no secret, reads the real arguments from stdin
// and then loads cf in the same process.
const CF_FROM_STDIN = `
let text = "";
for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk;
process.argv = [process.execPath, "cf", ...JSON.parse(text)];
await import(${JSON.stringify(pathToFileURL(CF_BIN).href)});
`;

// Every secret this run handles, so any text can be scrubbed before it is shown.
const secrets: string[] = [];

/** Removes passwords and the user:password part of any connection string. */
function scrub(text: string): string {
  let out = text.replace(/(postgres(?:ql)?:\/\/)[^@\s/]*@/gi, "$1***@");
  for (const secret of secrets) if (secret) out = out.split(secret).join("***");
  return out;
}

class SafeError extends Error {}

/** The owner's connection string for each binding, read from one env file. */
function owners(file: string): Map<string, URL> {
  if (!existsSync(file)) throw new SafeError(`${file} is missing. Copy .env.example to it first.`);
  const vars = parseEnv(readFileSync(file, "utf8"));
  for (const [name, value] of Object.entries(vars)) {
    if (!name.startsWith("MIGRATION_DATABASE_URL") || !value) continue;
    secrets.push(value);
    const { password } = new URL(value);
    if (password) secrets.push(password, decodeURIComponent(password));
  }
  return new Map(tenantDatabases(vars).map(({ binding, url }) => [binding, new URL(url)]));
}

/** In production: HYPERDRIVE -> learn-mcp-step-18; HYPERDRIVE_ENTERPRISE -> learn-mcp-step-18-enterprise. */
function configName(binding: string): string {
  return environments[TARGET as "staging" | "production"].worker + binding.slice(SHARED_BINDING.length).toLowerCase().replaceAll("_", "-");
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

/** Runs the Cloudflare CLI without a shell, with its arguments sent through stdin. */
function cf(args: string[]): string {
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", CF_FROM_STDIN], {
    cwd: STEP_DIR,
    encoding: "utf8",
    input: JSON.stringify(args),
    maxBuffer: 10 * 1024 * 1024,
    timeout: CF_TIMEOUT_MS,
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
    throw new SafeError(`cf ${args.slice(0, 2).join(" ")} gave no answer in ${CF_TIMEOUT_MS / 1000} seconds. Run this script again: a config that was created anyway is found by name and reused.`);
  }
  if (result.status !== 0) {
    const detail = scrub(`${result.stderr ?? ""}\n${result.stdout ?? ""}`).trim().split("\n").slice(-15).join("\n");
    throw new SafeError(`cf ${args.slice(0, 2).join(" ")} failed (exit ${result.status}):\n${detail}`);
  }
  return result.stdout;
}

/** The IDs of the existing configs, by name. */
function existingConfigs(): Map<string, string> {
  const out = cf(["hyperdrive", "list"]);
  const json = out.slice(out.indexOf("["));
  const configs = JSON.parse(json) as { id: string; name: string }[];
  return new Map(configs.map((c) => [c.name, c.id]));
}

async function main(): Promise<void> {
  // A step without a migration has no development branches, so no .env.
  const dev = existsSync(DEV_ENV) ? owners(DEV_ENV) : new Map<string, URL>();
  if (TARGET !== "staging" && TARGET !== "production") throw new SafeError("Say which one: npm run db:setup-hyperdrive -- staging (or production)");
  const target = owners(fileOf(TARGET));
  // Two environments on one branch would share their customers' data.
  const others = [DEV_ENV, fileOf(TARGET === "staging" ? "production" : "staging")].filter((f) => existsSync(f)).flatMap((f) => [...owners(f).values()]);
  const hosts = new Set([...target.values()].map((url) => url.hostname));
  if (hosts.size !== target.size || others.some((url) => hosts.has(url.hostname))) throw new SafeError("Two env files, or two lines of one, name the same Neon branch. Each needs its own.");

  // A branch starts with its parent's owner password, so a leak in one environment would open the other.
  const taken = new Set(others.map((url) => url.password));
  if ([...target.values()].some((url) => taken.has(url.password))) throw new SafeError("Two environments have the same owner password. First run: npm run db:owner-password:staging");

  // 1. Development: new passwords, written straight into .env.
  for (const [binding, owner] of dev) {
    const password = newPassword();
    await setConnectorPassword(owner, password);
    const local = new URL(owner);
    local.username = ROLE;
    local.password = password;
    secrets.push(local.toString());
    setEnvLine(DEV_ENV, LOCAL_VAR + binding, local.toString());
  }

  // 2. The deployed environment: skip a config that exists, so its password stays valid.
  const configs = existingConfigs();
  for (const [binding, owner] of target) {
    const name = configName(binding);
    const id = configs.get(name) ?? (await createConfig(name, owner));
    console.log(`${binding} (${name}): ${id}`);
  }
}

/** Sets a new connector password on the branch and hands it to a new Hyperdrive config. */
async function createConfig(name: string, owner: URL): Promise<string> {
  const password = newPassword();
  await setConnectorPassword(owner, password);
  const body = JSON.stringify({
    name,
    origin: {
      scheme: "postgres",
      host: owner.hostname,
      port: Number(owner.port || 5432),
      database: owner.pathname.replace(/^\//, "") || "neondb",
      user: ROLE,
      password,
    },
    caching: { disabled: true },
  });
  secrets.push(body);
  const out = cf(["hyperdrive", "create", "--body", body]);
  const id = /"id"\s*:\s*"([0-9a-f]{32})"/i.exec(out)?.[1];
  if (!id) throw new SafeError(`cf hyperdrive create succeeded for ${name} but printed no ID. Run npx cf hyperdrive list to find it.`);
  return id;
}

main().catch((error: unknown) => {
  // Only scrubbed text ever reaches the terminal.
  const message = error instanceof Error ? error.message : String(error);
  console.error(scrub(error instanceof SafeError ? message : `Setup failed: ${message}`));
  process.exitCode = 1;
});
