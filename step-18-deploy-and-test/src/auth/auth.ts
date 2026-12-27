// Better Auth for learn-mcp-step-18: the OAuth server that Claude and ChatGPT
// sign users in through when they add this MCP server as a connector.
//
// Created once at module level (like the MCP handler), so every request in
// this isolate shares one configured instance. It keeps no user data in
// memory: users, sessions, OAuth clients, tokens and company memberships all
// live in the AUTH_DB D1 database.
import { env } from "cloudflare:workers";
import type { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { SCOPES } from "../security/scopes";
import { workersCimdFetch } from "./cimd-fetch";
import { passwordInDurableObject } from "./password-hasher";

// The bindings this module reads. BETTER_AUTH_URL is a plain value in
// cloudflare.config.ts; BETTER_AUTH_SECRET is a secret (.dev.vars locally).
interface AuthEnv {
  AUTH_DB: D1Database;
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
}
const authEnv = env as AuthEnv;

// In the Worker, BETTER_AUTH_URL is always a string. The auth CLI (npx auth
// generate) loads this file in Node with an inert stub for cloudflare:workers,
// whose values are not strings, so it gets a placeholder origin instead. The
// origin doesn't change the generated schema.
const baseURL =
  typeof authEnv.BETTER_AUTH_URL === "string" ? authEnv.BETTER_AUTH_URL : "http://localhost:8787";

// The MCP endpoint is the protected resource. Tokens are issued with this
// exact URL as their audience, so a token for another server is useless here.
export const MCP_RESOURCE = new URL("/mcp", baseURL).toString();

// Where an invited person signs in and accepts (src/auth/pages.ts).
export const INVITATIONS_URL = new URL("/invitations", baseURL).toString();

// The two roles step 4 uses. The creator of a company is its admin.
export const ROLES = ["member", "admin"] as const;
export type Role = (typeof ROLES)[number];

// The auth CLI needs a real database to compare the schema against, so the
// options are built by a function: the Worker passes D1, and
// scripts/auth-schema.config.ts passes an empty in-memory SQLite database.
// One plugin list, so the generated schema always matches what runs.
export function createAuth(database: D1Database | DatabaseSync) {
  const auth = betterAuth({
    appName: "Stockroom",
    // D1 directly: Better Auth's Kysely adapter has a built-in D1 dialect.
    // D1 has no interactive transactions, so the adapter batches instead.
    database,
    // Signs session cookies and the signed OAuth query passed between pages.
    secret: authEnv.BETTER_AUTH_SECRET,
    // The public origin. Better Auth mounts its API under /api/auth, so the
    // issuer in every token is BETTER_AUTH_URL + "/api/auth".
    baseURL,

    // The sign-in method chosen in the plan. No email service yet, so email
    // verification is off; a real client deployment would turn it on.
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      // The same scrypt, run where it fits the free plan's CPU limit.
      password: passwordInDurableObject,
    },

    // Limits password guessing and client-registration floods. Better Auth
    // turns this on only when NODE_ENV is "production", which a Worker never
    // sets, and its default store is in-memory, which a Worker loses between
    // requests. So: always on, counted in D1 (the rateLimit table).
    // Built-in rules: sign-in and sign-up 3 per 10 s per IP.
    rateLimit: {
      enabled: true,
      storage: "database",
      customRules: {
        "/oauth2/register": { window: 60, max: 10 },
      },
    },

    advanced: {
      // The client's IP, for rate limiting and session records. Cloudflare
      // sets cf-connecting-ip itself and overwrites any value a client sends;
      // the default x-forwarded-for can be faked by any client.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },

    // /token is the jwt() plugin's session-to-JWT endpoint. MCP clients get
    // their tokens from /oauth2/token instead, so we switch the other one off.
    disabledPaths: ["/token"],

    databaseHooks: {
      user: {
        create: {
          // Every new user gets a personal company, with them as its admin, so
          // there is always a company to put in their token.
          after: async (user): Promise<void> => {
            await auth.api.createOrganization({
              body: {
                name: `${user.name || user.email}'s company`,
                slug: `personal-${user.id.toLowerCase()}`,
                userId: user.id,
              },
            });
          },
        },
      },
      session: {
        create: {
          // Start each sign-in with the user's only company active. Someone in
          // two or more starts with none, so they always choose one themselves
          // and never land in whichever happened to come first.
          before: async (session, ctx) => {
            if (!ctx) return;
            const memberships = await ctx.context.adapter.findMany<{ organizationId: string }>({
              model: "member",
              where: [{ field: "userId", value: session.userId }],
            });
            return {
              data: { ...session, activeOrganizationId: memberships.length === 1 ? memberships[0].organizationId : null },
            };
          },
        },
      },
    },

    plugins: [
      // Companies (tenants) and roles. creatorRole makes the creator an admin,
      // matching the step's member/admin roles (the plugin's default is "owner").
      // requireEmailVerificationOnInvitation: anyone can sign up with a
      // colleague's address, so an invitation counts only for a user whose
      // address is verified. The server sends no email yet, so an operator
      // verifies it by hand (TENANCY.md, "Limits").
      organization({ creatorRole: "admin", requireEmailVerificationOnInvitation: true }),

      // Signs access tokens as JWTs and publishes the public keys at
      // /api/auth/jwks, so /mcp can verify a token without a database call.
      // disableSettingJwtHeader stops it adding a JWT header to every session
      // response, which we don't use.
      jwt({ disableSettingJwtHeader: true }),

      // The OAuth 2.1 authorization server for MCP (it wraps oauthProvider(),
      // so we must not add oauthProvider() as well). It serves:
      //   /.well-known/oauth-protected-resource            (RFC 9728, for /mcp)
      //   /.well-known/oauth-authorization-server/api/auth (RFC 8414)
      //   /api/auth/oauth2/authorize, /token, /consent, /register ...
      mcp({
        resource: MCP_RESOURCE,
        // Our own pages (src/auth/pages.ts). The provider redirects to them
        // with a signed query that the page sends back to continue the flow.
        loginPage: "/sign-in",
        consentPage: "/consent",
        // openid/profile/email identify the user; offline_access lets the
        // client get a refresh token so the user isn't asked to sign in hourly.
        // The rest say what an app may do here (src/security/scopes.ts); the
        // user can leave some out on the consent page.
        scopes: ["openid", "profile", "email", "offline_access", ...SCOPES],

        // Fallback only: Dynamic Client Registration (RFC 7591). The 2026-07-28
        // spec prefers Client ID Metadata Documents (cimd() below) and keeps DCR
        // for clients that can't use them yet. Open registration means anyone
        // can create a client record, which is why it is the fallback: the user
        // still has to sign in and consent before that client gets a token.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,

        // After sign-in, bind the grant to one company. A user with exactly one
        // company gets that one (a brand-new user's first session is created
        // before their personal company exists). Everyone else chooses on
        // /select-company, every time they connect: that is how a user works in
        // another company, because no tool can switch it.
        postLogin: {
          page: "/select-company",
          // Consent (and the token's company) is stored per company.
          consentReferenceId: async ({ user, session }): Promise<string> => {
            const orgId = await resolveCompany((await auth.$context).adapter, user.id, session);
            if (!orgId) throw new Error("No company selected for this sign-in");
            return orgId;
          },
          // isContinuation is false when the flow first gets here and true when
          // the user comes back from the picker. Without that difference the
          // picker is either skipped (the browser still has an old choice) or
          // shown again after every choice, a loop.
          // The continue request is client-sent, so it proves nothing on its
          // own: the chosen company's membership is checked every time.
          shouldRedirect: async ({ user, session, isContinuation }): Promise<boolean> => {
            const { adapter } = await auth.$context;
            if (!isContinuation && (await companiesOf(adapter, user.id)).length > 1) return true;
            return (await resolveCompany(adapter, user.id, session)) === null;
          },
        },

        // Put the chosen company in the access token. referenceId is the value
        // consentReferenceId returned, so it was checked when the user signed in.
        // The role is NOT put in the token: /mcp re-reads it from the member
        // table on every request (prompt 5), so a demotion applies at once.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
      }),

      // Client ID Metadata Documents: the client_id is an HTTPS URL that we
      // fetch and validate. "mcp-2026-07-28" applies the MCP spec's profile
      // (client_name and redirect_uris required).
      cimd({
        fetchClientMetadataResource: workersCimdFetch,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
  return auth;
}

export const auth = createAuth(authEnv.AUTH_DB);

function activeOrganizationId(session: Record<string, unknown>): string | null {
  const value = session.activeOrganizationId;
  return typeof value === "string" && value.length > 0 ? value : null;
}

// The adapter method the two functions below need, so it accepts this instance's adapter.
interface MemberLookup {
  findMany<T>(query: {
    model: string;
    where: { field: string; value: string }[];
  }): Promise<T[]>;
}

async function companiesOf(adapter: MemberLookup, userId: string): Promise<string[]> {
  const memberships = await adapter.findMany<{ organizationId: string }>({
    model: "member",
    where: [{ field: "userId", value: userId }],
  });
  return memberships.map((m) => m.organizationId);
}

// Which company this sign-in is for, checked against the member table:
// the session's active company if the user is still a member of it, else
// their only company, else null (the user must choose on /select-company).
async function resolveCompany(
  adapter: MemberLookup,
  userId: string,
  session: Record<string, unknown>,
): Promise<string | null> {
  const companies = await companiesOf(adapter, userId);
  const active = activeOrganizationId(session);
  if (active && companies.includes(active)) return active;
  return companies.length === 1 ? companies[0] : null;
}
