// Has the company paid for this call? Asked at the start of every tool call,
// after the server knows who is calling (toolResult in src/index.ts).
//
// The plan is the one in the database for this request (src/tenant/context.ts),
// and the count is in the company's own object (src/state/company-usage.ts). If
// either can't be read, the call doesn't happen.
import { companyUsage } from "../state";
import type { TenantContext } from "../tenant/context";
import { RateLimitError } from "../tools/errors";
import { linksShown, plansUrl } from "./links";
import { count, monthOf, nextMonth, PLANS } from "./plans";

/** The month is used up. Not an HTTP error: the model must be able to read it and tell the user what to do. */
export class PlanLimitError extends RateLimitError {
  constructor(tenant: TenantContext, used: number, needed: number) {
    const { name, callsPerMonth } = PLANS[tenant.plan];
    const left = Math.max(0, callsPerMonth - used);
    super(
      (needed > 1 && left > 0
        ? `This needs ${needed} calls, and your company has ${count(left)} of the ${count(callsPerMonth)} in its ${name} plan left this month. `
        : `Your company has used all ${count(callsPerMonth)} calls in its ${name} plan this month. `) +
        `Nothing was done. The count starts again on ${nextMonth()}. ` +
        (!linksShown()
          ? "An admin of the company can ask Stockroom about its limit."
          : tenant.plan === "team"
            ? "This is the largest plan."
            : `To go on now, an admin of the company can upgrade: change_plan opens the payment page, and it still works. The plans: ${plansUrl()}`) +
        " Tell the user this, and don't repeat the call.",
    );
  }
}

/** Counts this many calls, or throws if they don't fit. The answer gives them back. */
export async function spend(tenant: TenantContext, calls: number): Promise<() => Promise<void>> {
  const month = monthOf();
  const usage = companyUsage(tenant);
  const { allowed, used } = await usage.spend(month, calls, PLANS[tenant.plan].callsPerMonth);
  if (!allowed) throw new PlanLimitError(tenant, used, calls);
  return async () => {
    try {
      await usage.giveBack(month, calls);
    } catch (error) {
      // The user's answer matters more than one call too many.
      console.error(JSON.stringify({ event: "usage_not_given_back", org: tenant.orgId, requestId: tenant.requestId, calls, error: (error as Error).name }));
    }
  };
}

/**
 * For a question about cost: throws now rather than after the user said yes. It
 * counts nothing. The call that asks was counted as 1, which is part of the cost.
 */
export async function requireRoom(tenant: TenantContext, calls: number): Promise<void> {
  const used = (await companyUsage(tenant).used(monthOf())) - 1;
  if (used + calls > PLANS[tenant.plan].callsPerMonth) throw new PlanLimitError(tenant, used, calls);
}

export const usedThisMonth = async (tenant: TenantContext): Promise<number> => companyUsage(tenant).used(monthOf());
