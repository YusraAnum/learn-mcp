// The queue consumer: the background half of bulk_import_orders. Cloudflare
// calls it with a batch of messages, outside any request, so nobody is signed
// in here. Each message is handled alone: one that fails is tried again
// without repeating the others.
//
// Try again (retry): anything that may work later. The database is asleep or
// slow, a connection dropped, or an error we didn't expect.
// Don't try again (ack): what will be just as wrong next time. A bad row, a
// person who may no longer import, an import that isn't theirs, a message that
// isn't one of ours.
import { isLowerPlan } from "../billing/plans";
import { forTenant } from "../db";
import { publishPending } from "../events/outbox";
import { inSpan, whose } from "../observability/spans";
import { recordAudit } from "../security/audit";
import { resumeTenant, routeForRecords } from "../tenant/context";
import { mayImportOrders } from "../tools/bulk-import";
import { importMessageSchema, type ImportMessage } from "./messages";
import { giveUpRows, refuseRows, saveRows, startedPlan } from "./store";

export const GAVE_UP = "The row couldn't be saved after several tries. Nothing is wrong with the row that we know of: import it again in a new file.";

// 30 s, 1 min, 2 min, 4 min: long enough for a database to wake or restart.
const retryDelaySeconds = (attempts: number) => Math.min(30 * 2 ** (attempts - 1), 600);

export async function consumeImports(batch: MessageBatch): Promise<void> {
  // The dead-letter queue has this same consumer (cloudflare.config.ts).
  const handle = batch.queue.endsWith("-dlq") ? giveUp : importRows;
  for (const message of batch.messages) {
    const parsed = importMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      console.error(JSON.stringify({ event: "import_message_invalid", id: message.id }));
      message.ack();
      continue;
    }
    try {
      // The request ID of the tool call that queued it, so both can be found together.
      await inSpan("queue handle import", { ...whose(parsed.data.tenant), "app.import_id": parsed.data.importId, "queue.attempt": message.attempts }, () => handle(parsed.data));
      message.ack();
    } catch (error) {
      // The error's name and code only: its message can hold a row's values.
      const { name, code } = error as { name?: string; code?: string };
      console.error(JSON.stringify({ event: "import_retry", ...about(parsed.data), queue: batch.queue, attempt: message.attempts, error: name, code }));
      message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
    }
  }
}

const PLAN_LOST = "Your company has a smaller plan now than when this import was started, so the rest was not imported.";

/** Writes one message's rows, if the person who started the import may still do that now, and the company still has the plan. */
async function importRows({ tenant: envelope, importId, rows }: ImportMessage): Promise<void> {
  // The membership and role in the database at this moment, not when the
  // import began: people are removed and demoted while work waits in a queue.
  const tenant = await resumeTenant(envelope);
  if (!tenant || !mayImportOrders(tenant.role)) {
    const reason = tenant
      ? "The person who started this import is no longer an admin of the company, so the rest was not imported."
      : "The person who started this import is no longer a member of the company, so the rest was not imported.";
    const records = await routeForRecords(envelope);
    await forTenant(records, (db) => refuseRows(db, envelope, importId, rows, reason), { write: true });
    await recordAudit(records, { ...envelope, action: "import.save_rows", outcome: "forbidden" });
    console.log(JSON.stringify({ event: "import_refused", ...about({ tenant: envelope, importId }) }));
    return;
  }
  const result = await forTenant(tenant, async (db) => {
    const started = await startedPlan(db, tenant.orgId, importId);
    if (started && isLowerPlan(tenant.plan, started)) {
      await refuseRows(db, envelope, importId, rows, PLAN_LOST);
      return null;
    }
    return saveRows(db, tenant, importId, rows);
  }, { write: true });
  if (result === null) {
    await recordAudit(tenant, { ...envelope, action: "import.save_rows", outcome: "forbidden" });
    console.log(JSON.stringify({ event: "import_refused", ...about({ tenant: envelope, importId }) }));
    return;
  }
  // If this fails the message comes back, finds its rows saved, and gets here again.
  await publishPending(tenant);
  await recordAudit(tenant, { ...envelope, action: "import.save_rows", outcome: "ok" });
  console.log(JSON.stringify({ event: "import_rows", ...about({ tenant: envelope, importId }), ...result }));
}

/**
 * The dead-letter queue: messages that ran out of tries. It writes no orders,
 * only that these rows failed, so the import still finishes. That is the
 * server's own record, not the user's action, so no role is needed.
 */
async function giveUp({ tenant: envelope, importId, rows }: ImportMessage): Promise<void> {
  const result = await forTenant(await routeForRecords(envelope), (db) => giveUpRows(db, envelope, importId, rows, GAVE_UP), { write: true });
  console.error(JSON.stringify({ event: "import_gave_up", ...about({ tenant: envelope, importId }), ...result }));
}

const about = ({ tenant, importId }: Pick<ImportMessage, "tenant" | "importId">) => ({ org: tenant.orgId, requestId: tenant.requestId, importId });
