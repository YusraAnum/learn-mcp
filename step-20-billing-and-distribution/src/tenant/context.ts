// The tenant context: who is calling, for which company, with which role, and
// where that company's data lives. Resolved ONCE per request, here, and handed
// to every tool. No tool looks any of it up for itself.
//
// - The user and company come ONLY from the verified access token: `sub` is
//   the user, `org_id` the company they picked when they connected. A token
//   speaks for one company for its whole life. No tool takes either as input.
// - Membership and role are read from the `member` table on every request, so
//   removing or demoting someone takes effect on their next call, not when
//   their token runs out. Membership decides WHICH company's data a call may
//   touch; the role decides WHAT it may do there.
// - The tier and database come from the `tenants` table in Neon. Tools never
//   need them: only src/db.ts reads ctx.database.
import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import { MCP_RESOURCE, ROLES, type Role } from "../auth/auth";
import { DatabaseUnavailableError, readPlacement, type Placement, type TenantRoute } from "../db";
import { tenantEnvelopeSchema } from "./names";

export interface TenantContext extends Placement {
  orgId: string;
  userId: string;
  role: Role;
  /** Ties together the logs, and later the background work, of one request. */
  requestId: string;
}

type ContextResult = { ok: true; tenant: TenantContext } | { ok: false; response: Response };

/** Turns a verified token's claims into a TenantContext, or an error response explaining why not. */
export async function resolveTenant(claims: JWTPayload): Promise<ContextResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims.org_id === "string" ? claims.org_id : "";
  if (!userId || !orgId) {
    return refuse(403, "This token has no company. Disconnect and reconnect the server, then choose a company.");
  }
  try {
    const tenant = await loadTenant(orgId, userId, crypto.randomUUID());
    return tenant
      ? { ok: true, tenant }
      : refuse(403, "You are no longer a member of the company you connected with. Ask an admin to add you back, or reconnect and choose another company.");
  } catch (error) {
    // Without the tenants table we don't know where the data is: stop, don't guess.
    if (error instanceof DatabaseUnavailableError) return refuse(503, error.message);
    throw error;
  }
}

/**
 * For background work (steps 12 to 15): turns an envelope back into a context
 * by checking the membership and role NOW, not when the work was queued.
 * Returns null if the person may no longer act for the company.
 */
export async function resumeTenant(envelope: unknown): Promise<TenantContext | null> {
  const { orgId, userId, requestId } = tenantEnvelopeSchema.parse(envelope);
  return loadTenant(orgId, userId, requestId);
}

/**
 * For background work that acts for NOBODY: where a company's data is, so the
 * server can record what became of its own work (an import that was refused or
 * given up) even after the person who started it has left. It has no user and
 * no role, so it must never be used to do what that person asked for.
 */
export async function routeForRecords(envelope: unknown): Promise<TenantRoute> {
  const { orgId } = tenantEnvelopeSchema.parse(envelope);
  return { orgId, database: (await readPlacement(orgId)).database };
}

async function loadTenant(orgId: string, userId: string, requestId: string): Promise<TenantContext | null> {
  // Membership first: nothing about a company is read for someone outside it.
  const role = await currentRole(userId, orgId);
  if (!role) return null;
  return { orgId, userId, role, requestId, ...(await readPlacement(orgId)) };
}

/** The user's role in the company right now, or null if they aren't a member. */
async function currentRole(userId: string, orgId: string): Promise<Role | null> {
  const db = (env as { AUTH_DB: D1Database }).AUTH_DB;
  const row = await db
    .prepare('SELECT role FROM "member" WHERE "userId" = ? AND "organizationId" = ? LIMIT 1')
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row ? parseRole(row.role) : null;
}

/** Better Auth stores several roles as a comma-separated list. Admin wins; an unknown role is refused. */
export function parseRole(stored: string): Role | null {
  const roles = stored.split(",").map((r) => r.trim());
  if (roles.includes("admin")) return "admin";
  if (roles.includes("member")) return "member";
  return null;
}

/**
 * The AuthInfo the MCP SDK hands to the server factory. The context rides in
 * `extra`, so the factory (and every handler it registers) can read it.
 */
export function toAuthInfo(claims: JWTPayload, tenant: TenantContext): AuthInfo {
  return {
    token: "", // on purpose: no tool can log it or pass it on to another service
    clientId: typeof claims.azp === "string" ? claims.azp : "",
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
    ...(typeof claims.exp === "number" && { expiresAt: claims.exp }),
    resource: new URL(MCP_RESOURCE),
    extra: { tenant },
  };
}

/** Reads the context back inside the server factory. Throws if it's missing. */
export function tenantFrom(authInfo: AuthInfo | undefined): TenantContext {
  const tenant = authInfo?.extra?.tenant as TenantContext | undefined;
  if (!tenant?.orgId || !ROLES.includes(tenant.role)) {
    // Only reachable if /mcp is wired without requireMcpAuth: fail closed.
    throw new Error("No verified tenant for this request");
  }
  return tenant;
}

// JSON-RPC shaped, like the SDK's own errors, so clients show the message.
function refuse(status: 403 | 503, message: string): ContextResult {
  return {
    ok: false,
    response: Response.json({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }, { status }),
  };
}
