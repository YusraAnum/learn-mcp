// Writes a policy and its passages. The caller has already opened a write
// transaction with the company set: forTenant() in the Worker, or npm run embed.
// Neither this file nor its callers' inputs decide the company: row-level
// security refuses any row that isn't the transaction's own company.
import type { Db } from "../db";
import { toVector } from "./embedder.ts";
import type { PolicyText } from "./policy-text.ts";

export interface EmbeddedPolicy extends PolicyText {
  documentId: string;
  /** One for each passage, in the same order. */
  embeddings: number[][];
  model: string;
}

/** The company's document with this name, if there is one. */
export function findPolicy(db: Db, orgId: string, documentId: string): Promise<{ title: string }[]> {
  return db.query<{ title: string }>("SELECT title FROM policy_documents WHERE org_id = $1 AND document_id = $2", [orgId, documentId]);
}

/** Replaces the company's previous version. Both steps are in the caller's transaction, so no one ever sees half a policy. Returns whether there was one. */
export async function replacePolicy(db: Db, orgId: string, policy: EmbeddedPolicy): Promise<boolean> {
  if (policy.embeddings.length !== policy.passages.length) throw new Error("Every passage needs its own embedding.");
  // Its passages go with it (ON DELETE CASCADE).
  const old = await db.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2 RETURNING document_id", [orgId, policy.documentId]);
  await db.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)", [orgId, policy.documentId, policy.title]);
  await db.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, $2, p.line, p.content, p.embedding::vector, $3
     FROM jsonb_to_recordset($4) AS p(line integer, content text, embedding text)`,
    [orgId, policy.documentId, policy.model, JSON.stringify(policy.passages.map((p, i) => ({ ...p, embedding: toVector(policy.embeddings[i]) })))],
  );
  return old.length > 0;
}
