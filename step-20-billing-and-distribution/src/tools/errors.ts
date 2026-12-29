// A mistake the caller can fix: a stale cursor, an unknown customer, a
// product that isn't in the catalog. Its message is written for the model and
// shown as a recoverable tool error. Never put database rows or SQL in it,
// only what the caller sent and what to do next.
export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

/** A signed-in member asking for something only admins may do. */
export class ForbiddenError extends ToolInputError {
  constructor(tool: string) {
    super(`403 Forbidden: ${tool} needs the admin role, and you are a member of this company. Ask one of your company's admins.`);
    this.name = "ForbiddenError";
  }
}

/** Too many changes in a minute, or the month's calls are used up (src/billing/usage.ts). */
export class RateLimitError extends ToolInputError {}

/** The role was read from the member table for this request, so a demotion already counts here. */
export function requireAdmin(tenant: { role: string }, tool: string): void {
  if (tenant.role !== "admin") throw new ForbiddenError(tool);
}
