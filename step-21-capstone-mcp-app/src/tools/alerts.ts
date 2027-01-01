// The inbox: what is new since the manager last looked (NOTES.md, decision 21).
// The rules for making an alert are in alert-rules.ts.
import { z } from "zod";
import { forTenant } from "../db";
import { DATA_NOTICE, quoted } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { readAlerts } from "./alert-rules";
import type { Alert, AlertList } from "./stock-output";
import { requireAdmin, ToolInputError } from "./errors";
import { amount, num, ORDERED_RULE, orderedWords } from "./stock-store";
import { writeStock } from "./stock-write";

export const alertsInput = z.object({
  includeRead: z.boolean().default(false).describe("true: also the ones that the manager has already seen."),
  limit: z.number().int().min(1).max(50).default(20),
});

/** Looking changes nothing: an alert is read when the manager says so. */
export const listAlerts = (tenant: TenantContext, { includeRead, limit }: z.infer<typeof alertsInput>): Promise<AlertList> =>
  forTenant(tenant, (db) => readAlerts(db, tenant.orgId, includeRead, limit));

function about({ kind, open, product, order, request }: Alert): string {
  if (product) {
    const ordered = product.openOrders.length === 0 ? "" : `. ${orderedWords(product)}`;
    return `${open ? "low stock" : "was low, and is above its reorder level again"}: ${amount(product.stock, product.unit, product.product)} now, reorder level ${num(product.reorderLevel)}${ordered}`;
  }
  if (order && kind === "order_waiting") return `order ${order.order} to ${quoted(order.supplier)} ${open ? "waits for the manager's approval" : "waited for approval, and is decided"}`;
  if (order) return `order ${order.order} to ${quoted(order.supplier)} ${open ? "is late" : "was late when this was raised"}: expected on ${order.expectedOn}${open && order.phone ? `. Phone ${quoted(order.phone)}` : ""}`;
  return `stock request ${request!.request} ${open ? "waits for the manager" : "waited, and is decided"}: ${request!.change > 0 ? "+" : ""}${amount(request!.change, request!.unit, request!.product)}, ${quoted(request!.reason)}`;
}

/** The lines without the notice, so that the day's sales can end with them. */
export function alertLines({ alerts, more }: AlertList): string {
  const lines = alerts.map((a) => `- Alert ${a.alert}, ${a.at}${a.read ? ", read" : ""}: ${about(a)}`);
  return `${lines.join("\n")}${more > 0 ? `\nAnd ${more} more.` : ""}${alerts.some((a) => a.product && a.product.openOrders.length > 0) ? ORDERED_RULE : ""}`;
}
export const alertsText = (list: AlertList): string =>
  list.alerts.length === 0
    ? "No unread alerts. What was already seen may still be low: get_low_stock_products shows it."
    : `${alertLines(list)}\nTell the user, and when the manager says that they have seen them, call mark_alerts_read.${DATA_NOTICE}`;

export const markReadInput = z.object({
  alerts: z.array(z.number().int().positive()).min(1).max(50).describe("The numbers of the alerts that the manager has seen, from list_alerts."),
});
export const markReadOutput = z.object({ read: z.array(z.number().int()), unread: z.number().int().describe("How many are still unread.") });

/** Nothing is lost by it: a read alert stays in the list, and low stock stays low. So it doesn't ask first. */
export async function markRead(tenant: TenantContext, { alerts }: z.infer<typeof markReadInput>): Promise<z.infer<typeof markReadOutput>> {
  requireAdmin(tenant, "mark_alerts_read");
  return writeStock(tenant, async (db) => {
    const wanted = [...new Set(alerts)];
    const known = new Set((await db.query<{ alert: number }>("SELECT alert_number AS alert FROM alerts WHERE org_id = $1 AND alert_number = ANY($2::int[])", [tenant.orgId, wanted])).map((r) => r.alert));
    const missing = wanted.filter((n) => !known.has(n));
    if (missing.length > 0) throw new ToolInputError(`Your company has no alert ${missing.join(", ")}. Nothing was changed. list_alerts shows them.`);
    await db.query("UPDATE alerts SET read_at = now(), read_by = $3 WHERE org_id = $1 AND alert_number = ANY($2::int[]) AND read_at IS NULL", [tenant.orgId, wanted, tenant.userId]);
    const [{ unread }] = await db.query<{ unread: number }>("SELECT count(*)::int AS unread FROM alerts WHERE org_id = $1 AND read_at IS NULL", [tenant.orgId]);
    return { read: wanted, unread };
  });
}
export const markReadText = ({ read, unread }: z.infer<typeof markReadOutput>): string => `Marked as read: ${read.join(", ")}. Still unread: ${unread}. A product that is still low gets a new alert only after it was refilled and runs low again.`;
