// The only way to a user's or a company's object. The name comes from the tenant context,
// which comes from the verified token, so a caller can't ask for someone
// else's: no tool takes a company, user or object name as input.
import { env } from "cloudflare:workers";
import { tenantObjectName } from "../tenant/names";
import type { CompanyUsage } from "./company-usage";
import { WRITES_PER_MINUTE, type UserState } from "./user-state";
import { RateLimitError } from "../tools/errors";

export function userState(tenant: { orgId: string; userId: string }): DurableObjectStub<UserState> {
  return (env as unknown as { USER_STATE: DurableObjectNamespace<UserState> }).USER_STATE.getByName(tenantObjectName(tenant));
}

/** The company's count for the month: one object for everybody in it. */
export function companyUsage(tenant: { orgId: string; userId: string }): DurableObjectStub<CompanyUsage> {
  return (env as unknown as { COMPANY_USAGE: DurableObjectNamespace<CompanyUsage> }).COMPANY_USAGE.getByName(tenantObjectName(tenant, "company"));
}

/** Every write tool calls this first (writeResult in src/index.ts). */
export async function requireWriteAllowance(tenant: { orgId: string; userId: string }): Promise<void> {
  const check = await userState(tenant).takeWrite();
  if (check.allowed) return;
  throw new RateLimitError(
    `Rate limit reached: you can make ${WRITES_PER_MINUTE} changes a minute. Nothing was changed by this call. ` +
      `Wait ${check.retryAfterSeconds} seconds, then try again. Reading still works.`,
  );
}
