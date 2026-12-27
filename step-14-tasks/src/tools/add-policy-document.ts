// add_policy_document: an admin adds a policy, or replaces its last version.
import { z } from "zod";
import { forTenant } from "../db";
import { embed } from "../search/embedder";
import { replacePolicy } from "../search/policy-store";
import { splitPolicy } from "../search/policy-text";
import { currentEmbedder } from "../search/workers-ai";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, ToolInputError } from "./errors";

// Room for a long policy, and a bound on what one call can cost.
export const MAX_CHARACTERS = 20_000;
export const MAX_RULES = 200;
export const MAX_RULE_CHARACTERS = 1_000;

export const addPolicyInput = z.object({
  documentId: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase words joined by hyphens, e.g. credit-terms.")
    .describe("The document's short name, e.g. returns. An existing document with this name is replaced."),
  title: z.string().trim().min(1).max(120).describe("The title shown in citations, e.g. Returns."),
  // No max here: checked below, so the error can say what to do about it.
  text: z.string().describe(`The whole document, one numbered rule per line. Up to ${MAX_CHARACTERS} characters and ${MAX_RULES} rules.`),
});

export const addPolicyOutput = z.object({
  documentId: z.string(),
  title: z.string(),
  rules: z.number().int(),
  replaced: z.boolean().describe("true if an earlier version was replaced."),
});
export type AddPolicyOutput = z.infer<typeof addPolicyOutput>;

export async function addPolicyDocument(tenant: TenantContext, input: z.infer<typeof addPolicyInput>): Promise<AddPolicyOutput> {
  requireAdmin(tenant, "add_policy_document"); // before any work or cost
  const { documentId, title, text } = input;
  if (text.length > MAX_CHARACTERS) {
    throw new ToolInputError(`The document is too large: ${text.length} characters, and the limit is ${MAX_CHARACTERS}. Nothing was saved. Split it into smaller documents, one per subject.`);
  }
  const { passages } = splitPolicy(text);
  if (passages.length === 0) throw new ToolInputError("The document has no rules in it. Nothing was saved. Write one numbered rule per line.");
  if (passages.length > MAX_RULES) {
    throw new ToolInputError(`The document is too large: ${passages.length} rules, and the limit is ${MAX_RULES}. Nothing was saved. Split it into smaller documents, one per subject.`);
  }
  const long = passages.find((p) => p.content.length > MAX_RULE_CHARACTERS);
  if (long) {
    throw new ToolInputError(`The rule on line ${long.line} is too long: ${long.content.length} characters, and the limit is ${MAX_RULE_CHARACTERS}. Nothing was saved. Split it into shorter rules, so each can be cited on its own.`);
  }

  const embedder = currentEmbedder();
  const embeddings = await embed(embedder, passages.map((p) => p.content));
  // The old version goes and the new one arrives in one transaction.
  const replaced = await forTenant(
    tenant,
    (db) => replacePolicy(db, tenant.orgId, { documentId, title, passages, embeddings, model: embedder.model }),
    { write: true },
  );
  return { documentId, title, rules: passages.length, replaced };
}

export function addPolicyText(r: AddPolicyOutput): string {
  return `${r.replaced ? "Replaced" : "Added"} "${r.title}" (${r.documentId}): ${r.rules} ${r.rules === 1 ? "rule" : "rules"}, searchable now.`;
}
