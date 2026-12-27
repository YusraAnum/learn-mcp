// The company tools: which companies the user belongs to, and (admins only)
// inviting and removing people.
//
// Better Auth's own organization endpoints need a signed-in browser session,
// and a tool call only has the connector's OAuth token. So these tools write
// through Better Auth's database adapter, and must do two things its endpoints
// would have done: check the caller's admin role (requireAdmin) and name the
// caller's company in every lookup (tenant.orgId).
//
// People are named by email, never by ID, and the company is never an input.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { auth, INVITATIONS_URL, ROLES } from "../auth/auth";
import { sendMessages } from "../events/messages";
import { DATA_NOTICE, quoted } from "../security/text";
import { confirmationToken, type Question } from "../security/question";
import { parseRole, type TenantContext } from "../tenant/context";
import { requireAdmin, ToolInputError } from "./errors";

const INVITATION_DAYS = 7;
// Stops a script (or a model in a loop) filling the table with invitations.
const MAX_PENDING_INVITATIONS = 100;

const email = z.email().max(254).transform((value) => value.toLowerCase());

interface Member {
  id: string;
  userId: string;
}
interface Invitation {
  id: string;
  email: string;
  inviterId: string;
  expiresAt: Date;
}

const authDb = () => (env as unknown as { AUTH_DB: D1Database }).AUTH_DB;
const adapter = async () => (await auth.$context).adapter;

// --- list_my_companies -------------------------------------------------------

export const myCompaniesOutput = z.object({
  companies: z.array(z.object({ name: z.string(), role: z.string(), current: z.boolean() })),
});
export type MyCompanies = z.infer<typeof myCompaniesOutput>;

export async function listMyCompanies(tenant: TenantContext): Promise<MyCompanies> {
  const { results } = await authDb()
    .prepare(
      `SELECT o."id" AS id, o."name" AS name, m."role" AS role
         FROM "member" m JOIN "organization" o ON o."id" = m."organizationId"
        WHERE m."userId" = ? ORDER BY o."name", o."id" LIMIT 100`,
    )
    .bind(tenant.userId)
    .all<{ id: string; name: string; role: string }>();
  return { companies: results.map(({ id, name, role }) => ({ name, role: parseRole(role) ?? role, current: id === tenant.orgId })) };
}

export function myCompaniesText({ companies }: MyCompanies): string {
  const lines = companies.map((c) => `- ${quoted(c.name)} (${c.role})${c.current ? ", the company this connection works in" : ""}`);
  return `${lines.join("\n")}\nTo work in another company, disconnect this server in your chat app, connect it again and choose that company. No tool can switch it.${DATA_NOTICE}`;
}

// --- invite_member -----------------------------------------------------------

export const inviteMemberInput = z.object({
  email: email.describe("Email address of the person to invite."),
  role: z.enum(ROLES).default("member").describe("Their role once they accept: member (default) or admin."),
  confirmationToken,
});
export const inviteMemberOutput = z.object({
  email: z.string(),
  role: z.enum(ROLES),
  expiresAt: z.string(),
  acceptAt: z.string(),
});
export type InvitedMember = z.infer<typeof inviteMemberOutput>;

export async function inviteMemberQuestion(tenant: TenantContext, { email: address, role }: z.infer<typeof inviteMemberInput>): Promise<Question> {
  requireAdmin(tenant, "invite_member");
  if (await findMember(tenant, address)) throw new ToolInputError(`${address} is already a member of your company. Nothing was changed.`);
  const can = role === "admin" ? "An admin can see everything, change settings, and invite and remove people." : "A member can see all sales and record orders.";
  return { summary: `Invite ${address} to your company as ${role}. ${can}`, type: address };
}

export async function inviteMember(tenant: TenantContext, input: z.infer<typeof inviteMemberInput>): Promise<InvitedMember> {
  requireAdmin(tenant, "invite_member");
  if (await findMember(tenant, input.email)) {
    throw new ToolInputError(`${input.email} is already a member of your company. Nothing was changed.`);
  }

  const db = await adapter();
  const pending = await db.findMany<Invitation>({
    model: "invitation",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "status", value: "pending" },
      { field: "expiresAt", operator: "gt", value: new Date() },
    ],
    limit: MAX_PENDING_INVITATIONS,
  });
  if (pending.some((invitation) => invitation.email === input.email)) {
    throw new ToolInputError(`${input.email} already has an open invitation to your company. They can accept it at ${INVITATIONS_URL}.`);
  }
  if (pending.length >= MAX_PENDING_INVITATIONS) {
    throw new ToolInputError(`Your company already has ${MAX_PENDING_INVITATIONS} open invitations. Wait for some to be accepted or to expire.`);
  }

  const expiresAt = new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000);
  await db.create({
    model: "invitation",
    data: {
      organizationId: tenant.orgId,
      email: input.email,
      role: input.role,
      status: "pending",
      expiresAt,
      createdAt: new Date(),
      inviterId: tenant.userId,
    },
  });
  return { email: input.email, role: input.role, expiresAt: expiresAt.toISOString(), acceptAt: INVITATIONS_URL };
}

export function inviteMemberText(r: InvitedMember): string {
  return `Invited ${r.email} as ${r.role}, until ${r.expiresAt.slice(0, 10)}. The server sends no email, so tell them yourself: sign in at ${r.acceptAt} with that address and accept. Their email address must be verified first.`;
}

// --- remove_member -----------------------------------------------------------

export const removeMemberInput = z.object({
  email: email.describe("Email address of the member to remove, as list_company_members shows it."),
  confirmationToken,
});
export const removeMemberOutput = z.object({ email: z.string(), removed: z.literal(true) });
export type RemovedMember = z.infer<typeof removeMemberOutput>;

export async function removeMemberQuestion(tenant: TenantContext, { email: address }: z.infer<typeof removeMemberInput>): Promise<Question> {
  await findRemovable(tenant, address);
  return { summary: `Remove ${address} from your company. They lose access on their next call, and the invitations they sent are canceled.`, type: address };
}

export async function removeMember(tenant: TenantContext, input: z.infer<typeof removeMemberInput>): Promise<RemovedMember> {
  const member = await findRemovable(tenant, input.email);

  const db = await adapter();
  // Their open invitations first: otherwise someone they invited (perhaps
  // their own second address) could still walk in after they are gone.
  await db.updateMany({
    model: "invitation",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "inviterId", value: member.userId },
      { field: "status", value: "pending" },
    ],
    update: { status: "canceled" },
  });
  // deleteMany, not delete-by-ID: the company is part of what is matched, and
  // a duplicate membership row can't leave them with access.
  await db.deleteMany({
    model: "member",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "userId", value: member.userId },
    ],
  });
  // Their event subscriptions end now and their receivers are told. If this
  // message is lost they still get nothing: every delivery checks membership.
  await sendMessages([{ kind: "member_removed", tenant: { orgId: tenant.orgId, userId: member.userId, requestId: tenant.requestId } }]).catch((error: Error) =>
    console.error(JSON.stringify({ event: "removal_not_queued", org: tenant.orgId, requestId: tenant.requestId, error: error.name })),
  );
  return { email: input.email, removed: true };
}

export function removeMemberText(r: RemovedMember): string {
  return `Removed ${r.email} from your company. Their next call to this server is refused, even though their token hasn't expired.`;
}

/** The member an admin may remove, or an error that says why not. */
async function findRemovable(tenant: TenantContext, address: string): Promise<Member> {
  requireAdmin(tenant, "remove_member");
  const member = await findMember(tenant, address);
  if (!member) {
    // The same answer for a stranger and for someone in another company.
    throw new ToolInputError(`${address} is not a member of your company. Nothing was changed.`);
  }
  if (member.userId === tenant.userId) {
    // Also means a company always keeps at least one admin: the caller.
    throw new ToolInputError("You can't remove yourself. Ask another admin of your company to do it.");
  }
  return member;
}

/** Finds a member of the caller's company by email. Someone else's member is simply not found. */
async function findMember(tenant: TenantContext, address: string): Promise<Member | null> {
  return authDb()
    .prepare(
      `SELECT m."id" AS id, m."userId" AS userId
         FROM "member" m JOIN "user" u ON u."id" = m."userId"
        WHERE m."organizationId" = ? AND lower(u."email") = ? LIMIT 1`,
    )
    .bind(tenant.orgId, address)
    .first<Member>();
}
