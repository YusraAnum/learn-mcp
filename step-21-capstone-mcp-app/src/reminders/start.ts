// The only code that starts a reminder. A run has no row-level security: its name
// starts from the verified company, and it reads the order from that company's data.
import { env } from "cloudflare:workers";
import { failure, inSpan, whose } from "../observability/spans";
import { tenantRunId, toEnvelope, type TenantEnvelope } from "../tenant/names";
import type { ReminderParams } from "./workflow";

/**
 * Call after the approval is saved. One order has one name, so it can't have two runs.
 * It never throws: the order is approved already, and saying that it failed would be wrong.
 * Without its run, a late order is still noticed at the next change in the shop.
 */
export async function startReminder(tenant: TenantEnvelope, order: number): Promise<void> {
  const runs = (env as unknown as { DELIVERY_REMINDERS: Workflow<ReminderParams> }).DELIVERY_REMINDERS;
  try {
    await inSpan("workflow start", { ...whose(tenant), "app.order": order }, () => runs.create({ id: tenantRunId(tenant, "order", order), params: { tenant: toEnvelope(tenant), order } }));
  } catch (error) {
    console.error(JSON.stringify({ event: "reminder_not_started", org: tenant.orgId, requestId: tenant.requestId, order, error: failure(error).name }));
  }
}
