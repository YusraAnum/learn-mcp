// add_policy_document: an admin adds a policy, or replaces its last version.
import { z } from "zod";
import { forTenant } from "../db";
import { embed } from "../search/embedder";
import { findPolicy, replacePolicy } from "../search/policy-store";
import { splitPolicy } from "../search/policy-text";
import { currentEmbedder } from "../search/workers-ai";
import { confirmationToken, type Question } from "../security/question";
import { quoted, VISIBLE_LINE } from "../security/text";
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
  title: z.string().trim().min(1).max(120).refine((text) => VISIBLE_LINE.test(text), "Use one line of plain text.").describe("The title shown in citations, e.g. Returns."),
  text: z
    .string()
    .min(1)
    .max(MAX_CHARACTERS, `The document is too large: the limit is ${MAX_CHARACTERS} characters. Nothing was saved. Split it into smaller documents, one per subject.`)
    .describe(`The whole document, one numbered rule per line. Up to ${MAX_CHARACTERS} characters and ${MAX_RULES} rules.`),
  confirmationToken,
});

export const addPolicyOutput = z.object({
  documentId: z.string(),
  title: z.string(),
  rules: z.number().int(),
  replaced: z.boolean().describe("true if an earlier version was replaced."),
});
export type AddPolicyOutput = z.infer<typeof addPolicyOutput>;

type AddPolicyInput = z.infer<typeof addPolicyInput>;

export async function addPolicyQuestion(tenant: TenantContext, { documentId, title, text }: AddPolicyInput): Promise<Question> {
  requireAdmin(tenant, "add_policy_document"); // before any work or cost
  const rules = readRules(text).length;
  const [old] = await forTenant(tenant, (db) => findPolicy(db, tenant.orgId, documentId));
  const what = old ? `Replace the policy ${quoted(old.title)} (${documentId}), which is deleted, with` : "Add the policy";
  return { summary: `${what} ${quoted(title)} (${documentId}), ${rules} ${rules === 1 ? "rule" : "rules"}. Everyone in your company gets it at once.`, type: documentId };
}

/** The document's rules, or an error that says why it can't be saved. */
function readRules(text: string) {
  const { passages } = splitPolicy(text);
  if (passages.length === 0) throw new ToolInputError("The document has no rules in it. Nothing was saved. Write one numbered rule per line.");
  if (passages.length > MAX_RULES) {
    throw new ToolInputError(`The document is too large: ${passages.length} rules, and the limit is ${MAX_RULES}. Nothing was saved. Split it into smaller documents, one per subject.`);
  }
  const long = passages.find((p) => p.content.length > MAX_RULE_CHARACTERS);
  if (long) {
    throw new ToolInputError(`The rule on line ${long.line} is too long: ${long.content.length} characters, and the limit is ${MAX_RULE_CHARACTERS}. Nothing was saved. Split it into shorter rules, so each can be cited on its own.`);
  }

  return passages;
}

export async function addPolicyDocument(tenant: TenantContext, { documentId, title, text }: AddPolicyInput): Promise<AddPolicyOutput> {
  requireAdmin(tenant, "add_policy_document");
  const passages = readRules(text);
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
  return `${r.replaced ? "Replaced" : "Added"} ${quoted(r.title)} (${r.documentId}): ${r.rules} ${r.rules === 1 ? "rule" : "rules"}, searchable now.`;
}
