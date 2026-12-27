// find_products: the company's products whose descriptions are nearest in
// meaning to what the user needs, or "abstained".
//
// It also searches the names by words. Meaning alone misses sizes and codes:
// "Syrup 750ml" scored below the threshold for both 750ml syrups (NOTES.md),
// because 750ml means almost nothing to the model. Policies have no codes, and
// their question set needs no help, so search_sales_policy uses meaning only.
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { embed, toVector } from "../search/embedder";
import { minSimilarity } from "../search/threshold";
import { currentEmbedder } from "../search/workers-ai";
import type { TenantContext } from "../tenant/context";
import type { EmbeddedQuestion } from "./policy-search";
import { DATA_NOTICE, quoted } from "../security/text";

const TOP = 5;

export const findProductsInput = z.object({
  need: z.string().trim().min(3).max(300).describe("What the user is looking for, in their own words, e.g. 'something to sweeten iced coffee'"),
});

export const findProductsOutput = z.object({
  abstained: z.boolean().describe("true when no product is close enough to what was asked for."),
  message: z.string(),
  products: z.array(
    z.object({
      name: z.string(),
      category: z.string(),
      listPrice: z.number(),
      description: z.string().nullable(),
      matchedBy: z.enum(["words", "meaning"]).describe("words: the name contains every word asked for."),
      similarity: z.number().nullable().describe("null when the description isn't embedded yet."),
    }),
  ),
  notSearched: z.number().int().describe("Products this search can only find by name, because their description isn't embedded yet."),
});
export type FindProductsOutput = z.infer<typeof findProductsOutput>;
type Product = Omit<FindProductsOutput["products"][number], "matchedBy">;

// plainto_tsquery asks for EVERY word, so an ordinary sentence rarely matches a name by accident.
const BY_WORDS_SQL = `
  SELECT p.name, c.name AS category, p.list_price::float8 AS "listPrice", p.description,
         CASE WHEN p.description_embedding_model = $3 THEN 1 - (p.description_embedding <=> $2::vector) END AS similarity
  FROM products p
  JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
  WHERE p.org_id = $1 AND to_tsvector('english', p.name) @@ plainto_tsquery('english', $4)
  ORDER BY similarity DESC NULLS LAST, p.name
  LIMIT ${TOP}`;

const NEAREST_SQL = `
  SELECT p.name, c.name AS category, p.list_price::float8 AS "listPrice", p.description,
         1 - (p.description_embedding <=> $2::vector) AS similarity
  FROM products p
  JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
  WHERE p.org_id = $1 AND p.description_embedding_model = $3
  ORDER BY p.description_embedding <=> $2::vector
  LIMIT ${TOP}`;

const NOT_SEARCHED_SQL = `
  SELECT count(*)::int AS n FROM products
  WHERE org_id = $1 AND description_embedding_model IS DISTINCT FROM $2`;

export async function nearestProducts(db: Db, orgId: string, need: EmbeddedQuestion & { text: string }): Promise<FindProductsOutput> {
  const [{ n: notSearched }] = await db.query<{ n: number }>(NOT_SEARCHED_SQL, [orgId, need.model]);
  const vector = toVector(need.embedding);
  const byWords = await db.query<Product>(BY_WORDS_SQL, [orgId, vector, need.model, need.text]);
  const nearest = await db.query<Product & { similarity: number }>(NEAREST_SQL, [orgId, vector, need.model]);
  const named = new Set(byWords.map((p) => p.name));
  const byMeaning = nearest.filter((p) => p.similarity >= minSimilarity(need.model) && !named.has(p.name));
  // An exact name comes first; then the nearest by meaning.
  const products = [
    ...byWords.map((p) => ({ ...p, matchedBy: "words" as const })),
    ...byMeaning.map((p) => ({ ...p, matchedBy: "meaning" as const })),
  ]
    .slice(0, TOP)
    .map((p) => ({ ...p, similarity: p.similarity === null ? null : Math.round(p.similarity * 1000) / 1000 }));
  const found = products.length
    ? "These are the closest products, best first. Read each description and offer only the ones that fit; name each product exactly as written."
    : "No product is close enough. Tell the user the catalog has nothing like it. Don't suggest a product that isn't listed here.";
  const gap = notSearched ? ` ${notSearched} of the company's products could only be searched by name, so say the answer may be incomplete.` : "";
  return { abstained: products.length === 0, message: found + gap, products, notSearched };
}

export async function findProducts(tenant: TenantContext, input: z.infer<typeof findProductsInput>): Promise<FindProductsOutput> {
  const embedder = currentEmbedder();
  const [embedding] = await embed(embedder, [input.need]);
  return forTenant(tenant, (db) => nearestProducts(db, tenant.orgId, { embedding, model: embedder.model, text: input.need }));
}

export function findProductsText(result: FindProductsOutput): string {
  const lines = result.products.map((p) => `- ${quoted(p.name)} (${quoted(p.category)}, ${p.listPrice.toFixed(2)}; matched by ${p.matchedBy}${p.similarity === null ? "" : `, similarity ${p.similarity.toFixed(2)}`}): ${p.description ? quoted(p.description, 500) : "no description"}`);
  return [result.message, ...lines].join("\n") + (lines.length ? DATA_NOTICE : "");
}
