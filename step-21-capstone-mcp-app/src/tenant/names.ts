// Names that start with the company. Everything the server stores or sends
// outside Postgres (Durable Objects, background messages) has no
// row-level security behind it, so the name itself must keep companies apart.
// Always build names here; never write `org:${...}` by hand.
import { z } from "zod";

// Better Auth IDs are random letters and digits. Checking the shape means no
// ID can contain ":" and so reach into another company's names.
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function safeId(value: string, what: string): string {
  if (!ID.test(value)) throw new Error(`Not a valid ${what}.`);
  return value;
}

/** A Durable Object name: one object per user in a company, or one for the whole company. */
export function tenantObjectName(ctx: { orgId: string; userId: string }, scope: "user" | "company" = "user"): string {
  const company = `org:${safeId(ctx.orgId, "company ID")}`;
  return scope === "company" ? company : `${company}:user:${safeId(ctx.userId, "user ID")}`;
}

/** A Workflow run's ID. Cloudflare allows no ":" in it. The number comes last, so two companies can't share one. */
export function tenantRunId(ctx: { orgId: string }, what: string, number: number): string {
  return `${what}-${safeId(ctx.orgId, "company ID")}-${number}`;
}

/**
 * Who a queue message, Workflow run or event acts for.
 * It says who STARTED the work, and proves nothing about what they may do now:
 * the handler must pass it to resumeTenant() before touching data. That is why
 * it carries no role and no tier.
 */
export const tenantEnvelopeSchema = z.strictObject({
  orgId: z.string().regex(ID),
  userId: z.string().regex(ID),
  requestId: z.uuid(),
});
export type TenantEnvelope = z.infer<typeof tenantEnvelopeSchema>;

export function toEnvelope(ctx: TenantEnvelope): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}
