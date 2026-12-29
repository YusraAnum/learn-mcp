// The write that causes events: save, commit, answer the user, and send the
// events afterwards. A slow or broken queue can't slow down or undo an order.
import { waitUntil } from "cloudflare:workers";
import { forTenant, type Db } from "../db";
import { userState } from "../state";
import type { TenantContext } from "../tenant/context";
import { toEnvelope } from "../tenant/names";
import { ToolInputError } from "../tools/errors";
import { publishPending } from "./outbox";

/**
 * Runs `work` in one write transaction, then passes on the events it recorded.
 *
 * Before the transaction, the user's own object is told to check the outbox in
 * a minute. If everything goes well that is called off. If the queue is down,
 * or this Worker stops right after the commit, the object's alarm sends what
 * was left (src/state/user-state.ts).
 */
export async function writeWithEvents<T>(tenant: TenantContext, work: (db: Db) => Promise<T>): Promise<T> {
  const state = userState(tenant);
  const reminder = await state.remindToPublish(toEnvelope(tenant));
  let result: T;
  try {
    result = await forTenant(tenant, work, { write: true });
  } catch (error) {
    // A refused order was certainly not saved. After any other error the commit
    // may still have happened, so the reminder stays.
    if (error instanceof ToolInputError) waitUntil(state.forgetReminder(reminder).catch(() => {}));
    throw error;
  }
  waitUntil(
    publishPending(tenant)
      .then(() => state.forgetReminder(reminder))
      .catch((error: Error & { code?: string }) => {
        console.error(JSON.stringify({ event: "publish_failed", org: tenant.orgId, requestId: tenant.requestId, error: error.name, code: error.code }));
      }),
  );
  return result;
}
