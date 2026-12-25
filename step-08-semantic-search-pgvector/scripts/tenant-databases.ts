// Which databases hold company data, read from the env file. Naming rule:
//
//   MIGRATION_DATABASE_URL             -> the HYPERDRIVE binding (shared tables)
//   MIGRATION_DATABASE_URL_ENTERPRISE  -> the HYPERDRIVE_ENTERPRISE binding
//   MIGRATION_DATABASE_URL_<NAME>      -> the HYPERDRIVE_<NAME> binding
//
// All are the OWNER's direct connection strings, only ever used by scripts.
import { Client } from "pg";
import { assertDirectUrl } from "./migrate.ts";

export const SHARED_BINDING = "HYPERDRIVE";
const URL_VAR = /^MIGRATION_DATABASE_URL(_[A-Z0-9_]+)?$/;

export interface TenantDatabase {
  binding: string;
  url: string;
}

/** Every database in the env, the shared one first. */
export function tenantDatabases(vars: Record<string, string | undefined>): TenantDatabase[] {
  const found = Object.entries(vars).flatMap(([name, url]) => {
    const match = URL_VAR.exec(name);
    return match && url ? [{ binding: `${SHARED_BINDING}${match[1] ?? ""}`, url }] : [];
  });
  if (!found.some((d) => d.binding === SHARED_BINDING)) {
    throw new Error("MIGRATION_DATABASE_URL is not set. Copy .env.example to .env and paste the branch's direct connection string.");
  }
  for (const { url } of found) assertDirectUrl(url);
  const targets = found.map(({ url }) => `${new URL(url).host}${new URL(url).pathname}`);
  if (new Set(targets).size !== targets.length) {
    throw new Error("Two MIGRATION_DATABASE_URL settings point at the same database. A dedicated company needs its own.");
  }
  return found.sort((a, b) => (a.binding === SHARED_BINDING ? -1 : b.binding === SHARED_BINDING ? 1 : a.binding.localeCompare(b.binding)));
}

/** Connects as the owner, runs `work`, and always closes the connection. */
export async function withOwner<T>(url: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  client.on("error", (error) => console.error(`Connection error: ${error.name}`));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}
