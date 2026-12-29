// bulk_import_orders: takes a CSV of past orders, records the import, puts its
// rows on a queue and answers at once. The consumer (src/imports/consumer.ts)
// writes the orders in the background; get_import_status reports on it.
//
// Admins only: it loads a company's history in one go, which is a set-up job.
// The price comes from the file here, unlike create_order, because an old
// order must keep what the customer paid then.
import { z } from "zod";
import type { Plan } from "../billing/plans";
import { forTenant, type Db } from "../db";
import { HEADER, MAX_BYTES, MAX_ROWS, readImportCsv } from "../imports/csv";
import { sendMessages, toMessages } from "../imports/messages";
import { confirmationToken, type Question } from "../security/question";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, ToolInputError } from "./errors";

/** Asked when the import starts, and again by the consumer before every message. */
export const mayImportOrders = (role: string): boolean => role === "admin";

export const bulkImportInput = z.object({
  csv: z
    .string()
    .min(1)
    .max(MAX_BYTES)
    .describe(
      `The CSV text, exactly as the user gave it. The first row is the header: ${HEADER}. Dates are YYYY-MM-DD, prices are plain numbers such as 18.50. At most ${MAX_ROWS} rows. Each row becomes one order with one product.`,
    ),
  confirmationToken,
});

export const bulkImportOutput = z.object({
  importId: z.string(),
  totalRows: z.number().int(),
  /** True if this same file was already being imported, so nothing new was started. */
  alreadyStarted: z.boolean(),
});
export type BulkImportOutput = z.infer<typeof bulkImportOutput>;

const LOCK_IMPORTS = "SELECT pg_advisory_xact_lock(hashtextextended('imports:' || $1, 0))";
// The same file in the last day that saved orders, or is still being worked on.
const SAME_FILE = `
  SELECT i.import_id AS "importId", i.created_by AS "createdBy" FROM imports i
  WHERE i.org_id = $1 AND i.file_hash = $2 AND i.refused_reason IS NULL AND i.created_at > now() - interval '1 day'
    AND (EXISTS (SELECT 1 FROM orders o WHERE o.org_id = $1 AND o.import_id = i.import_id)
      OR (i.created_at > now() - interval '1 hour'
          AND (SELECT count(*) FROM import_failures f WHERE f.org_id = $1 AND f.import_id = i.import_id) < i.total_rows))
  ORDER BY i.created_at DESC LIMIT 1`;
const INSERT_IMPORT = "INSERT INTO imports (org_id, import_id, created_by, file_hash, total_rows, started_plan) VALUES ($1, $2, $3, $4, $5, $6)";
const NOT_QUEUED = "UPDATE imports SET refused_reason = 'The rows could not be put on the queue, so nothing was imported.' WHERE org_id = $1 AND import_id = $2";

/** Records a new import, or finds the one already made from the same file. */
export async function recordImport(db: Db, orgId: string, input: { importId: string; userId: string; fileHash: string; totalRows: number; plan: Plan }): Promise<{ importId: string; createdBy: string } | null> {
  await db.query(LOCK_IMPORTS, [orgId]); // two identical calls at once: the second waits, then finds the first
  const [same] = await db.query<{ importId: string; createdBy: string }>(SAME_FILE, [orgId, input.fileHash]);
  if (same) return same;
  await db.query(INSERT_IMPORT, [orgId, input.importId, input.userId, input.fileHash, input.totalRows, input.plan]);
  return null;
}

/** The count is what the user types, so they have to look at it. */
export async function bulkImportQuestion(tenant: TenantContext, { csv }: z.infer<typeof bulkImportInput>): Promise<Question> {
  requireAdmin(tenant, "bulk_import_orders");
  const rows = readImportCsv(csv).length;
  return { summary: `Import ${rows} ${rows === 1 ? "row" : "rows"} as ${rows === 1 ? "a real order" : "real orders"} of your company. No tool can delete them again.`, type: String(rows) };
}

export async function bulkImportOrders(tenant: TenantContext, { csv }: z.infer<typeof bulkImportInput>): Promise<BulkImportOutput> {
  requireAdmin(tenant, "bulk_import_orders");
  const rows = readImportCsv(csv);
  const importId = crypto.randomUUID();
  const fileHash = await sha256(JSON.stringify(rows));

  const same = await forTenant(tenant, (db) => recordImport(db, tenant.orgId, { importId, userId: tenant.userId, fileHash, totalRows: rows.length, plan: tenant.plan }), { write: true });
  if (same) {
    if (same.createdBy !== tenant.userId) throw new ToolInputError("Another admin of your company already imported this same file in the last day. Nothing new was started. list_orders shows the orders.");
    return { importId: same.importId, totalRows: rows.length, alreadyStarted: true };
  }

  // The import is recorded first, so a message never arrives before it exists.
  try {
    await sendMessages(toMessages(tenant, importId, rows));
  } catch (error) {
    // Refused, so that a message that did get through writes nothing.
    await forTenant(tenant, (db) => db.query(NOT_QUEUED, [tenant.orgId, importId]), { write: true });
    console.error(JSON.stringify({ event: "import_not_queued", org: tenant.orgId, requestId: tenant.requestId, importId, error: (error as Error).name }));
    throw new ToolInputError("The rows couldn't be put on the queue just now. Nothing was imported. Please try the same file again in a moment.");
  }
  return { importId, totalRows: rows.length, alreadyStarted: false };
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function bulkImportText({ importId, totalRows, alreadyStarted }: BulkImportOutput): string {
  return alreadyStarted
    ? `This same file was already imported in the last day, so nothing new was started. Its import is ${importId}: call get_import_status to see how it went.`
    : `Import ${importId} has started: ${totalRows} rows are being saved in the background, and none is confirmed yet. Call get_import_status with this ID in a few seconds to see which were saved and which failed.`;
}
