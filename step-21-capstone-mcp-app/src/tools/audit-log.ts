// list_audit_log: an admin asks who did what in their company.
import { z } from "zod";
import { forTenant } from "../db";
import { OUTCOMES } from "../security/audit";
import type { TenantContext } from "../tenant/context";
import { requireAdmin } from "./errors";

export const auditLogInput = z.object({
  action: z.string().regex(/^[a-z_.]{1,64}$/).optional().describe("Only this tool, e.g. remove_member."),
  outcome: z.enum(OUTCOMES).optional().describe("Only calls that ended like this, e.g. forbidden."),
  before: z.number().int().positive().optional().describe("For older entries: the nextBefore of the last answer."),
  limit: z.number().int().min(1).max(100).default(30).describe("Entries per page, 1 to 100 (default 30)."),
});

export const auditLogOutput = z.object({
  entries: z.array(z.object({ at: z.string(), user: z.string(), action: z.string(), outcome: z.enum(OUTCOMES), requestId: z.string() })),
  nextBefore: z.number().int().nullable().describe("Pass as before for older entries. null: there are none."),
});
export type AuditLog = z.infer<typeof auditLogOutput>;

const PAGE = `
  SELECT entry_id::float8 AS id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at,
         user_id AS "user", action, outcome, request_id AS "requestId"
  FROM audit_log
  WHERE org_id = $1
    AND ($2::text IS NULL OR action = $2) AND ($3::text IS NULL OR outcome = $3)
    AND ($4::bigint IS NULL OR entry_id < $4)
  ORDER BY entry_id DESC LIMIT $5`;

export async function listAuditLog(tenant: TenantContext, { action, outcome, before, limit }: z.infer<typeof auditLogInput>): Promise<AuditLog> {
  requireAdmin(tenant, "list_audit_log");
  const rows = await forTenant(tenant, (db) =>
    db.query<AuditLog["entries"][number] & { id: number }>(PAGE, [tenant.orgId, action ?? null, outcome ?? null, before ?? null, limit + 1]),
  );
  const page = rows.slice(0, limit);
  return { entries: page.map(({ id: _id, ...entry }) => entry), nextBefore: rows.length > limit ? page[page.length - 1].id : null };
}

export function auditLogText({ entries, nextBefore }: AuditLog): string {
  if (entries.length === 0) return "No entries match.";
  return `${entries.map((e) => `- ${e.at} · user ${e.user} · ${e.action} · ${e.outcome}`).join("\n")}${nextBefore === null ? "" : `\nOlder entries: call again with before ${nextBefore}.`}`;
}
