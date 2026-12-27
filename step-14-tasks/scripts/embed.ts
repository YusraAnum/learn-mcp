// Embeds one company's policies and product descriptions, and loads them:
//   npm run embed -- <organization ID> <folder in policies/>
//   npm run embed:prod -- <organization ID> <folder in policies/>
// Run it again after changing a policy file, a description or the model.
//
// It runs in Node on your machine. The database's connection string comes from
// .env (or .env.production), and the Workers AI token from .env.ai. It is named
// WORKERS_AI_API_TOKEN on purpose: cf would pick up a CLOUDFLARE_API_TOKEN and
// use it for deploys too.
//
// - The tenants table says which database the company lives in, so a company's
//   policies can't be loaded into the wrong one by a mistyped argument.
// - The model is called first, outside the transaction. Then everything lands
//   in one transaction, or nothing does.
// - EMBEDDER=test uses the test embedder instead: no token and no network.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "pg";
import { EmbeddingError, WORKERS_AI_MODEL, embed, toVector, type Embedder } from "../src/search/embedder.ts";
import { replacePolicy, type EmbeddedPolicy } from "../src/search/policy-store.ts";
import { splitPolicy, type PolicyText } from "../src/search/policy-text.ts";
import { testEmbedder } from "../src/search/test-embedder.ts";
import { assertOrgId } from "./seed-my-company.ts";
import { SHARED_BINDING, tenantDatabases, withOwner, type TenantDatabase } from "./tenant-databases.ts";

/** bge-m3 over HTTPS. Never puts the token, or the text it sent, in an error. */
export function restEmbedder(accountId: string, token: string): Embedder {
  return {
    model: WORKERS_AI_MODEL,
    async embed(texts) {
      const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${WORKERS_AI_MODEL}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ text: texts }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        const hint = response.status === 401 || response.status === 403 ? " Check the token and its Workers AI permissions." : "";
        throw new EmbeddingError(`Workers AI answered ${response.status}.${hint}`);
      }
      return ((await response.json()) as { result?: { data?: number[][] } }).result?.data ?? [];
    },
  };
}

export function chooseEmbedder(vars: Record<string, string | undefined>): Embedder {
  if (vars.EMBEDDER === "test") return testEmbedder;
  const { WORKERS_AI_ACCOUNT_ID: account, WORKERS_AI_API_TOKEN: token } = vars;
  if (!account || !token) throw new Error("Put WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .env.ai (see .env.example).");
  if (!/^[0-9a-f]{32}$/.test(account)) throw new Error("WORKERS_AI_ACCOUNT_ID should be 32 letters and digits.");
  return restEmbedder(account, token);
}

/** Every .md file in the folder; the file's name is the document's ID. */
export async function readPolicies(folder: string): Promise<(PolicyText & { documentId: string })[]> {
  const files = (await readdir(folder)).filter((f) => f.endsWith(".md")).sort();
  if (!files.length) throw new Error(`No .md files in ${folder}.`);
  return Promise.all(
    files.map(async (file) => {
      const policy = splitPolicy(await readFile(join(folder, file), "utf8"));
      if (!policy.title || !policy.passages.length) throw new Error(`${file} needs a "# Title" and at least one rule.`);
      return { documentId: file.slice(0, -3), ...policy };
    }),
  );
}

async function setCompany(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

/** The database a company lives in: its row in tenants, or the shared one. */
export async function databaseOf(databases: TenantDatabase[], orgId: string): Promise<TenantDatabase> {
  const binding = await withOwner(databases[0].url, async (client) => {
    await client.query("BEGIN READ ONLY");
    await setCompany(client, orgId);
    const { rows } = await client.query<{ database_binding: string }>("SELECT database_binding FROM tenants WHERE org_id = $1", [orgId]);
    await client.query("COMMIT");
    return rows[0]?.database_binding ?? SHARED_BINDING;
  });
  const found = databases.find((d) => d.binding === binding);
  if (!found) throw new Error(`That company lives in ${binding}, but the env file has no connection string for it.`);
  return found;
}

/** Loads the policies and embeds the product descriptions, in one transaction. */
export async function loadCompany(
  client: Client,
  orgId: string,
  policies: (PolicyText & { documentId: string })[],
  embedder: Embedder,
): Promise<{ documents: number; passages: number; products: number }> {
  // Read the products first, then call the model with no transaction open.
  await client.query("BEGIN READ ONLY");
  await setCompany(client, orgId);
  const { rows: products } = await client.query<{ product_id: string; description: string }>(
    "SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
    [orgId],
  );
  await client.query("COMMIT");
  if (!products.length) throw new Error("That company has no products with a description. Check the organization ID, and seed it first (npm run db:seed).");

  const passages = policies.flatMap((p) => p.passages.map((passage) => passage.content));
  const vectors = await embed(embedder, [...passages, ...products.map((p) => p.description)]);
  let next = 0;
  const embedded: EmbeddedPolicy[] = policies.map((p) => ({
    ...p,
    embeddings: vectors.slice(next, (next += p.passages.length)),
    model: embedder.model,
  }));

  await client.query("BEGIN");
  try {
    await setCompany(client, orgId);
    const db = { query: async (sql: string, params?: unknown[]) => (await client.query(sql, params)).rows };
    for (const policy of embedded) await replacePolicy(db, orgId, policy);
    for (const [i, product] of products.entries()) {
      const { rowCount } = await client.query(
        // The description is in the WHERE too: if someone changed it while the
        // model was working, this embedding belongs to the old text.
        `UPDATE products SET description_embedding = $3::vector, description_embedding_model = $4
         WHERE org_id = $1 AND product_id = $2 AND description = $5`,
        [orgId, product.product_id, toVector(vectors[passages.length + i]), embedder.model, product.description],
      );
      if (rowCount !== 1) throw new Error("A product changed while its description was being embedded. Nothing was saved: run this again.");
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return { documents: policies.length, passages: passages.length, products: products.length };
}

async function main(): Promise<void> {
  const [orgId, folder] = process.argv.slice(2);
  assertOrgId(orgId);
  if (!folder || !/^[a-z0-9-]+$/.test(folder)) throw new Error("Give the company's folder in policies/: npm run embed -- <orgId> <folder>");
  const policies = await readPolicies(join(import.meta.dirname, "..", "policies", folder));
  const embedder = chooseEmbedder(process.env);
  const database = await databaseOf(tenantDatabases(process.env), orgId);
  console.log(`Database: ${database.binding}, ${new URL(database.url).hostname}\nModel: ${embedder.model}`);
  const done = await withOwner(database.url, (client) => loadCompany(client, orgId, policies, embedder));
  console.log(`Loaded ${done.documents} policies (${done.passages} passages) and ${done.products} product descriptions.`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
