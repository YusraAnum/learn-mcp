// Who is calling /mcp, built fresh on every request.
//
// - The user and the company come ONLY from the verified access token: `sub`
//   is the user, `org_id` is the company they chose when they connected
//   (src/auth/auth.ts puts it there). No tool, resource or prompt takes a
//   user or company ID as input, so a caller can't ask for someone else's data.
// - The role is NOT trusted from the token. It is read from the `member`
//   table on every request, so removing or demoting someone takes effect on
//   their very next call, not when their token expires.
import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import { MCP_RESOURCE, ROLES, type Role } from "./auth";

export interface Identity {
  userId: string;
  orgId: string;
  role: Role;
  /** The OAuth client (Claude, ChatGPT, ...) the user connected through. */
  clientId: string;
}

type IdentityResult = { ok: true; identity: Identity } | { ok: false; response: Response };

/** Turns a verified token's claims into an Identity, or a 403 explaining why not. */
export async function resolveIdentity(claims: JWTPayload): Promise<IdentityResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims.org_id === "string" ? claims.org_id : "";
  const clientId = typeof claims.azp === "string" ? claims.azp : "";
  if (!userId || !orgId || !clientId) {
    return deny("This token has no company. Disconnect and reconnect the server, then choose a company.");
  }

  const role = await currentRole(userId, orgId);
  if (!role) {
    return deny("You are no longer a member of the company you connected with. Ask an admin to add you back, or reconnect and choose another company.");
  }
  return { ok: true, identity: { userId, orgId, role, clientId } };
}

/** The user's role in the company right now, or null if they aren't a member. */
async function currentRole(userId: string, orgId: string): Promise<Role | null> {
  const db = (env as { AUTH_DB: D1Database }).AUTH_DB;
  const row = await db
    .prepare('SELECT role FROM "member" WHERE "userId" = ? AND "organizationId" = ? LIMIT 1')
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;
  // Better Auth stores several roles as a comma-separated list. Admin wins.
  const roles = row.role.split(",").map((r) => r.trim());
  if (roles.includes("admin")) return "admin";
  if (roles.includes("member")) return "member";
  return null; // A role step 4 doesn't know (e.g. "owner"): refuse rather than guess.
}

/**
 * The AuthInfo the MCP SDK hands to the server factory. The identity rides in
 * `extra`, so the factory (and every tool handler it registers) can read it.
 */
export function toAuthInfo(token: string, claims: JWTPayload, identity: Identity): AuthInfo {
  return {
    token,
    clientId: identity.clientId,
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
    ...(typeof claims.exp === "number" && { expiresAt: claims.exp }),
    resource: new URL(MCP_RESOURCE),
    extra: { identity },
  };
}

/** Reads the identity back inside the server factory. Throws if it's missing. */
export function identityFrom(authInfo: AuthInfo | undefined): Identity {
  const identity = authInfo?.extra?.identity as Identity | undefined;
  if (!identity || !ROLES.includes(identity.role)) {
    // Only reachable if /mcp is wired without requireMcpAuth: fail closed.
    throw new Error("No verified identity for this request");
  }
  return identity;
}

// 403: the token is valid, but this user may not use this company's data.
// JSON-RPC shaped, like the SDK's own errors, so clients show the message.
function deny(message: string): IdentityResult {
  return {
    ok: false,
    response: Response.json(
      { jsonrpc: "2.0", error: { code: -32001, message }, id: null },
      { status: 403 },
    ),
  };
}
