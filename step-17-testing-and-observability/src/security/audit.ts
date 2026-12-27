// The audit log: who called which tool, when, and how it ended. It is a table
// in the company's own database that the server can add to and read, but not
// change or empty (migration 0016).
//
// It never holds what was asked or answered: no input, name, email or figure.
import { waitUntil } from "cloudflare:workers";
import { forTenant, type TenantRoute } from "../db";

export const OUTCOMES = [
  "ok", // it did what was asked
  "asked", // it stopped to ask the user, and did nothing
  "refused", // a mistake in the input, or a confirmation that didn't count
  "forbidden", // the person's role isn't enough
  "no_scope", // the app wasn't given this right
  "limited", // too many changes in a minute
  "failed", // something broke
] as const;
export type Outcome = (typeof OUTCOMES)[number];

export interface AuditEntry {
  userId: string;
  requestId: string;
  /** A tool, or a piece of background work such as "import.save_rows". */
  action: string;
  outcome: Outcome;
}

/**
 * Adds one line. It never throws: the work is already done, and saying it
 * failed would be wrong. A line that couldn't be written is in the Worker's log.
 */
export async function recordAudit(company: TenantRoute, { userId, requestId, action, outcome }: AuditEntry): Promise<void> {
  try {
    await forTenant(
      company,
      (db) => db.query("INSERT INTO audit_log (org_id, user_id, request_id, action, outcome) VALUES ($1, $2, $3, $4, $5)", [company.orgId, userId, requestId, action, outcome]),
      { write: true },
    );
  } catch (error) {
    const { name, code } = error as { name?: string; code?: string };
    console.error(JSON.stringify({ event: "audit_not_written", org: company.orgId, user: userId, requestId, action, outcome, error: name, code }));
  }
}

/** The same without keeping the caller waiting: for reads and refusals. */
export function recordAuditLater(company: TenantRoute, entry: AuditEntry): void {
  waitUntil(recordAudit(company, entry));
}
