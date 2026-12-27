// Company members, read from Better Auth's tables in D1.
//
// The company is always the caller's own (tenant.orgId from the verified
// token). There is no parameter for another company, so an admin of one
// company can't list another company's members.
import { env } from "cloudflare:workers";
import type { TenantContext } from "../tenant/context";

export interface CompanyMember {
  userId: string;
  name: string;
  email: string;
  role: string;
  joinedAt: string;
}

export async function listCompanyMembers(tenant: Pick<TenantContext, "orgId">): Promise<CompanyMember[]> {
  const db = (env as { AUTH_DB: D1Database }).AUTH_DB;
  const { results } = await db
    .prepare(
      `SELECT u."id" AS userId, u."name" AS name, u."email" AS email,
              m."role" AS role, m."createdAt" AS joinedAt
         FROM "member" m
         JOIN "user" u ON u."id" = m."userId"
        WHERE m."organizationId" = ?
        ORDER BY m."createdAt"
        LIMIT 200`,
    )
    .bind(tenant.orgId)
    .all<CompanyMember>();
  // Better Auth stores dates as text or as epoch numbers depending on the
  // driver; always hand the model an ISO string.
  return results.map((m) => ({ ...m, joinedAt: new Date(m.joinedAt).toISOString() }));
}

/** The IDs of everyone in the company at this moment: who an event may be delivered to. */
export async function listMemberIds(orgId: string): Promise<string[]> {
  const db = (env as { AUTH_DB: D1Database }).AUTH_DB;
  const { results } = await db.prepare('SELECT DISTINCT "userId" AS userId FROM "member" WHERE "organizationId" = ?').bind(orgId).all<{ userId: string }>();
  return results.map((row) => row.userId);
}
