// The only way to a user's object. The name comes from the tenant context,
// which comes from the verified token, so a caller can't ask for someone
// else's: no tool takes a company, user or object name as input.
import { env } from "cloudflare:workers";
import { tenantObjectName } from "../tenant/names";
import { WRITES_PER_MINUTE, type UserState } from "./user-state";
import { ToolInputError } from "../tools/errors";

export function userState(tenant: { orgId: string; userId: string }): DurableObjectStub<UserState> {
  return (env as unknown as { USER_STATE: DurableObjectNamespace<UserState> }).USER_STATE.getByName(tenantObjectName(tenant));
}

/** Every write tool calls this first (writeResult in src/index.ts). */
export async function requireWriteAllowance(tenant: { orgId: string; userId: string }): Promise<void> {
  const check = await userState(tenant).takeWrite();
  if (check.allowed) return;
  throw new ToolInputError(
    `Rate limit reached: you can make ${WRITES_PER_MINUTE} changes a minute. Nothing was changed by this call. ` +
      `Wait ${check.retryAfterSeconds} seconds, then try again. Reading still works.`,
  );
}
