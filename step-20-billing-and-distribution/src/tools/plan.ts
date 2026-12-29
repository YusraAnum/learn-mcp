// get_my_plan and change_plan. Both count for nothing, and both still work when
// the month is used up.
//
// change_plan changes no plan. It only makes the address of a page on Stripe,
// where the user pays or cancels. The plan changes when Stripe tells the server
// (src/billing/webhook.ts), so a model that says "done" too early is just wrong.
import type { ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { linksShown, plansUrl } from "../billing/links";
import { BIG_REPORT_CALLS, count, nextMonth, PLANS, type PaidPlan, type Plan } from "../billing/plans";
import { openCheckouts, readBilling, saveCheckout } from "../billing/store";
import { closeCheckout, createCheckout, createPortal, StripeError } from "../billing/stripe";
import { usedThisMonth } from "../billing/usage";
import { forBilling } from "../db";
import { openOutside } from "../security/confirm";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, ToolInputError } from "./errors";
import type { MyPlanOutput } from "./plan-output";

const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

export async function getMyPlan(tenant: TenantContext): Promise<MyPlanOutput> {
  const [billing, used] = await Promise.all([readBilling(tenant.orgId), usedThisMonth(tenant)]);
  const { name, callsPerMonth } = PLANS[billing.plan];
  const shown = linksShown();
  return {
    plan: billing.plan,
    planName: name,
    used,
    limit: callsPerMonth,
    left: Math.max(0, callsPerMonth - used),
    resetsOn: nextMonth(),
    status: billing.status,
    renewsOn: billing.endsAt || billing.plan === "free" ? null : day(billing.renewsAt),
    endsOn: billing.plan === "free" ? null : day(billing.endsAt),
    bigReportCalls: BIG_REPORT_CALLS,
    plans: shown ? (Object.keys(PLANS) as Plan[]).map((plan) => ({ plan, ...PLANS[plan] })) : [],
    plansUrl: shown ? plansUrl() : null,
    canChange: shown && tenant.role === "admin",
  };
}

export function myPlanText(p: MyPlanOutput): string {
  const lines = [
    `Your company is on the ${p.planName} plan: ${count(p.used)} of ${count(p.limit)} calls used this month, ${count(p.left)} left. The count starts again on ${p.resetsOn}.`,
    ...(p.status === "past_due" ? ["Stripe couldn't take the last payment and is trying again."] : []),
    ...(p.status === "unpaid" ? ["The last payment failed, so the paid plan is paused."] : []),
    ...(p.endsOn ? [`The plan was cancelled and ends on ${p.endsOn}.`] : p.renewsOn ? [`It renews on ${p.renewsOn}.`] : []),
    `A sales report of a year or more counts as ${p.bigReportCalls} calls.`,
    ...(p.plansUrl ? [`The plans: ${p.plansUrl}. ${p.canChange ? "You are an admin, so change_plan can open the payment page if you want another one." : "Only an admin of the company can change it."}`] : []),
  ];
  return lines.join(" ");
}

export const changePlanInput = z.object({
  plan: z.enum(["pro", "team", "free"]).describe("The plan the user asked for. free cancels the paid plan at the end of the time that is paid for."),
});
export const changePlanOutput = z.object({
  requested: z.enum(["pro", "team", "free"]),
  /** The plan the company has at this moment: opening a page changes nothing. */
  planNow: z.enum(["free", "pro", "team"]),
  /** For an app that can't open a page itself: the address to give the user. */
  url: z.string().nullable(),
});
export type ChangePlanOutput = z.infer<typeof changePlanOutput>;

export async function changePlan(tenant: TenantContext, ctx: ServerContext, { plan }: z.infer<typeof changePlanInput>): Promise<ChangePlanOutput> {
  requireAdmin(tenant, "change_plan");
  const message = plan === "free"
    ? "Open Stripe's page to cancel your company's paid plan? Nothing changes until you confirm there."
    : `Open Stripe's page to move your company to the ${PLANS[plan].name} plan, $${PLANS[plan].dollarsPerMonth} a month? Nothing is paid until you confirm there.`;
  // The address is made only when it is needed: not again when the user comes back.
  const { url } = await openOutside(ctx, tenant, { tool: "change_plan", args: { plan } }, message, () => stripePage(tenant, plan));
  return { requested: plan, planNow: (await readBilling(tenant.orgId)).plan, url };
}

/** The address of the right page on Stripe, or an error that says why there is none. */
async function stripePage(tenant: TenantContext, plan: Plan): Promise<string> {
  const now = await readBilling(tenant.orgId);
  const running = now.customer !== null && now.subscription !== null && now.status !== "ended" && now.status !== "none";
  if (plan === "free" && !running) throw new ToolInputError("Your company is on the Free plan already. There is nothing to cancel.");
  if (plan === "free" && now.endsAt) throw new ToolInputError(`The plan is cancelled already. It is paid until ${day(now.endsAt)}, and your company has the Free plan after that.`);
  if (plan === now.plan && now.status === "active" && !now.endsAt) throw new ToolInputError(`Your company is on the ${PLANS[plan].name} plan already.`);
  try {
    // A failed payment or a cancelled plan is put right on Stripe's overview page.
    if (running) return await createPortal(now.customer!, now.subscription!, now.status === "active" && !now.endsAt ? plan : null);
    return await checkoutPage(tenant, plan as PaidPlan, now.customer);
  } catch (error) {
    if (!(error instanceof StripeError)) throw error;
    console.error(JSON.stringify({ event: "stripe_page_failed", org: tenant.orgId, requestId: tenant.requestId, code: error.code }));
    throw new ToolInputError("Stripe's page couldn't be opened just now. Nothing was changed and nothing was paid. Please try again in a moment.");
  }
}

async function checkoutPage(tenant: TenantContext, plan: PaidPlan, customer: string | null): Promise<string> {
  // Two payment pages open at once could both be paid. So the older one is closed first.
  for (const id of await forBilling(tenant.orgId, (db) => openCheckouts(db, tenant.orgId))) {
    if ((await closeCheckout(id)) === "paid") throw new ToolInputError("Your company has just paid for a plan, and Stripe's confirmation is on its way. Wait a minute, then call get_my_plan. Don't pay again.");
  }
  const page = await createCheckout(plan, customer, tenant.requestId);
  await forBilling(tenant.orgId, (db) => saveCheckout(db, tenant.orgId, tenant.userId, plan, page), { write: true });
  return page.url;
}

export function changePlanText({ requested, planNow, url }: ChangePlanOutput): string {
  if (requested === planNow) return `Stripe has confirmed it: your company is on the ${PLANS[planNow].name} plan.`;
  const next = `Your company is still on the ${PLANS[planNow].name} plan. It changes only when Stripe confirms it, so check with get_my_plan before you tell the user it is done.`;
  return url ? `Give the user this link to Stripe's own page, exactly as it is. They open it in their browser: ${url}\nNever ask for card details in the chat. ${next}` : `The user opened Stripe's page. ${next}`;
}
