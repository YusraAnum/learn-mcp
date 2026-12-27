// search_sales_policy: the company's own rules nearest in meaning to a
// question, each with the document and line to cite, or "abstained".
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { embed, toVector } from "../search/embedder";
import { minSimilarity } from "../search/threshold";
import { currentEmbedder } from "../search/workers-ai";
import type { TenantContext } from "../tenant/context";
import { ToolInputError } from "./errors";
import { DATA_NOTICE, quoted } from "../security/text";

const TOP = 3;

export const searchPolicyInput = z.object({
  question: z.string().trim().min(3).max(500).describe("The user's question in their own words, e.g. 'Can I give a new customer 15% off?'"),
});

export const searchPolicyOutput = z.object({
  abstained: z.boolean().describe("true when no rule is close enough: the policies don't answer this."),
  message: z.string(),
  passages: z.array(
    z.object({
      documentId: z.string(),
      title: z.string(),
      line: z.number().int(),
      content: z.string(),
      similarity: z.number(),
    }),
  ),
});
export type SearchPolicyOutput = z.infer<typeof searchPolicyOutput>;

/** A question already turned into numbers, and the model that did it. */
export interface EmbeddedQuestion {
  embedding: number[];
  model: string;
}

// ORDER BY the distance itself, nearest first, with a LIMIT: the only form a
// vector index can serve. Sorting by similarity instead could never use one.
const NEAREST_SQL = `
  SELECT p.document_id AS "documentId", d.title, p.line, p.content,
         1 - (p.embedding <=> $2::vector) AS similarity
  FROM policy_passages p
  JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
  WHERE p.org_id = $1 AND p.embedding_model = $3
  ORDER BY p.embedding <=> $2::vector
  LIMIT ${TOP}`;

const COUNT_SQL = `
  SELECT count(*)::int AS total, count(*) FILTER (WHERE embedding_model <> $2)::int AS "otherModel"
  FROM policy_passages WHERE org_id = $1`;

export async function findPassages(db: Db, orgId: string, question: EmbeddedQuestion): Promise<SearchPolicyOutput> {
  const [count] = await db.query<{ total: number; otherModel: number }>(COUNT_SQL, [orgId, question.model]);
  if (count.total === 0) {
    return { abstained: true, message: "This company has no policies loaded, so say that you can't answer from its policies. An admin can add one with add_policy_document.", passages: [] };
  }
  // Skipping those rows quietly could hide the one rule that answers the question.
  if (count.otherModel > 0) {
    throw new ToolInputError("Some of this company's policies were embedded with a different model, so they can't be searched. Whoever runs this server must run npm run embed for this company.");
  }

  const nearest = await db.query<SearchPolicyOutput["passages"][number]>(NEAREST_SQL, [orgId, toVector(question.embedding), question.model]);
  const passages = nearest
    .filter((p) => p.similarity >= minSimilarity(question.model))
    .map((p) => ({ ...p, similarity: Math.round(p.similarity * 1000) / 1000 }));
  if (passages.length === 0) {
    return { abstained: true, message: "No policy rule is close enough to this question. Tell the user the company's policies don't cover it, and to ask their manager. Don't answer from general knowledge.", passages: [] };
  }
  return { abstained: false, message: "Answer only from these rules and cite the title and line of each one you use. The nearest rule may still not answer the question: read it, and check any amount or limit against it.", passages };
}

export async function searchSalesPolicy(tenant: TenantContext, input: z.infer<typeof searchPolicyInput>): Promise<SearchPolicyOutput> {
  const embedder = currentEmbedder();
  // Before the transaction, so no database connection waits for the model.
  const [embedding] = await embed(embedder, [input.question]);
  return forTenant(tenant, (db) => findPassages(db, tenant.orgId, { embedding, model: embedder.model }));
}

export function searchPolicyText(result: SearchPolicyOutput): string {
  const rules = result.passages.map((p) => `- ${quoted(p.title)}, line ${p.line} (similarity ${p.similarity.toFixed(2)}): ${quoted(p.content, 1_000)}`);
  return [result.message, ...rules].join("\n") + (rules.length ? DATA_NOTICE : "");
}
