// First import, on purpose: sets Zod up before the MCP SDK loads (see the file).
import "./zod-first";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireMcpAuth } from "@better-auth/mcp";
import { auth, MCP_RESOURCE } from "./auth/auth";
import { listCompanyMembers } from "./auth/members";
import { renderAuthPage } from "./auth/pages";
import { DatabaseUnavailableError, forTenant } from "./db";
import { resolveTenant, tenantFrom, toAuthInfo, type TenantContext } from "./tenant/context";
import { describeSchema, describeSchemaInput, describeSchemaOutput, describeSchemaText } from "./tools/describe-schema";
import {
  answerBusinessQuestion,
  answerBusinessQuestionInput,
  answerBusinessQuestionOutput,
  answerText,
} from "./tools/business-questions";
import { compareDesigns, compareDesignsInput, compareDesignsOutput, compareText } from "./tools/compare-designs";
import { listOrders, listOrdersInput, listOrdersOutput, listOrdersText } from "./tools/orders";
import { getSalesSummary, salesSummaryInput, salesSummaryOutput, salesSummaryText } from "./tools/sales-summary";
import { createOrder, createOrderInput, createOrderOutput, createOrderText } from "./tools/create-order";
import { getSettings, settingsOutput, settingsText, updateSettings, updateSettingsInput } from "./tools/settings";
import {
  inviteMember,
  inviteMemberInput,
  inviteMemberOutput,
  inviteMemberText,
  listMyCompanies,
  myCompaniesOutput,
  myCompaniesText,
  removeMember,
  removeMemberInput,
  removeMemberOutput,
  removeMemberText,
} from "./tools/companies";
import { ForbiddenError, requireAdmin, ToolInputError } from "./tools/errors";

// The annotations every read tool shares: they only read, and only this server's database.
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/**
 * Runs a tool and shapes its result: structured content plus a short
 * text summary, or a recoverable error the model can explain to the user.
 * - ToolInputError: the caller's mistake (or a missing role); its message says what to fix.
 * - DatabaseUnavailableError: the database is slow or asleep; try again.
 * - Anything else: a generic message. Details go to the Worker log (name and
 *   code only), never to the model.
 */
async function toolResult<T extends Record<string, unknown>>(
  tenant: TenantContext,
  tool: string,
  run: () => Promise<T>,
  text: (result: T) => string,
) {
  try {
    const result = await run();
    return { content: [{ type: "text" as const, text: text(result) }], structuredContent: result };
  } catch (error) {
    if (error instanceof ToolInputError) {
      console.log(JSON.stringify({ event: "tool_rejected", org: tenant.orgId, requestId: tenant.requestId, tool }));
      // A 403 already names the tool, and must read as one.
      const message = error instanceof ForbiddenError ? error.message : `${tool}: ${error.message}`;
      return { isError: true, content: [{ type: "text" as const, text: message }] };
    }
    logToolError(tenant, tool, error);
    const code = (error as { code?: string }).code;
    const message =
      error instanceof DatabaseUnavailableError
        ? `${tool}: ${error.message}`
        : code === "23505" // unique_violation: two writes raced for the same number
          ? `${tool}: another change landed at the same moment, so nothing was saved. Please try again.`
          : `${tool} couldn't reach Stockroom's data just now. Please try again in a moment.`;
    return { isError: true, content: [{ type: "text" as const, text: message }] };
  }
}

// Helper: record an unexpected tool failure for the Worker's logs. Only the
// tool name, the error's name and its SQLSTATE code: never the message (pg
// puts row values in messages and details), arguments, query parameters or
// tokens (book lesson 19.10: no rows in logs).
function logToolError(tenant: TenantContext, tool: string, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  const code = (err as { code?: string }).code;
  console.error(JSON.stringify({ event: "tool_error", org: tenant.orgId, requestId: tenant.requestId, tool, error: err.name, code }));
}

// createMcpHandler is created once at module level when the Worker starts.
// The factory builds a fresh McpServer and registers tools on every request,
// ensuring no shared state between concurrent requests (per the 2026-07-28 spec).
const handler = createMcpHandler(
  // factory: builds a new McpServer per request with its tools registered.
  // The factory's argument is NOT the Worker env (it is { era, authInfo, requestInfo });
  // the bindings the tools need come from cloudflare:workers inside src/db.ts and src/auth/.
  // authInfo carries the tenant context resolved once for this request (in the
  // fetch handler below); every tool handler registered here closes over it.
  async ({ authInfo }) => {
    const tenant = tenantFrom(authInfo);
    const server = new McpServer({
      name: "learn-mcp-step-07",
      version: "1.0.0",
    });

    // ----------------------------------------------------------
    // whoami — who the server thinks is calling
    // Use when: the user asks which account or company they are connected as.
    // Reads only the tenant context; takes no input, so it can't be pointed
    // at another user or company.
    // ----------------------------------------------------------
    server.registerTool(
      "whoami",
      {
        title: "Who Am I",
        description:
          "Show the signed-in user's ID, the company they connected with, and their current role in it (member or admin). Takes no input.",
        inputSchema: z.object({}),
        outputSchema: z.object({
          userId: z.string(),
          orgId: z.string(),
          role: z.enum(["member", "admin"]),
        }),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async () => {
        const result = { userId: tenant.userId, orgId: tenant.orgId, role: tenant.role };
        return {
          content: [
            {
              type: "text",
              text: `You are user ${result.userId}, a ${result.role} of company ${result.orgId}.`,
            },
          ],
          structuredContent: result,
        };
      }
    );

    // ----------------------------------------------------------
    // list_company_members — admin only
    // Use when: an admin asks who is in their company and with which role.
    // The company is always the caller's own, from the verified token; the
    // role is the one read from the member table for this request.
    // ----------------------------------------------------------
    server.registerTool(
      "list_company_members",
      {
        title: "List Company Members",
        description:
          "Admins only. List the people in your company with their name, email, role (member or admin) and when they joined. Takes no input; members get a 403 error.",
        inputSchema: z.object({}),
        outputSchema: z.object({
          members: z.array(
            z.object({
              userId: z.string(),
              name: z.string(),
              email: z.string(),
              role: z.string(),
              joinedAt: z.string(),
            })
          ),
        }),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async () =>
        toolResult(
          tenant,
          "list_company_members",
          async () => {
            requireAdmin(tenant, "list_company_members");
            return { members: await listCompanyMembers(tenant) };
          },
          ({ members }) => members.map((m) => `${m.name} <${m.email}>: ${m.role}`).join("\n") || "No members.",
        )
    );

    // ----------------------------------------------------------
    // Company tools. None takes a company: they act for the one in the token.
    // ----------------------------------------------------------

    // list_my_companies — the companies this user belongs to
    // Use when: the user asks which companies they have, or how to switch.
    server.registerTool(
      "list_my_companies",
      {
        title: "List My Companies",
        description:
          "List the companies you belong to, your role in each, and which one this connection works in. Use when the user asks which companies they have or wants to work in another one. No tool can switch company: the user must disconnect this server, connect it again and choose the other company. Takes no input.",
        inputSchema: z.object({}),
        outputSchema: myCompaniesOutput,
        annotations: READ_ONLY,
      },
      async () => toolResult(tenant, "list_my_companies", () => listMyCompanies(tenant), myCompaniesText)
    );

    // get_company_settings — the company's own currency, year start and threshold
    // Use when: the user asks how their company is set up.
    server.registerTool(
      "get_company_settings",
      {
        title: "Get Company Settings",
        description:
          "Show your company's settings: currency, the month its financial year starts, and the order total from which a sale counts as large. Any member can read them. Takes no input.",
        inputSchema: z.object({}),
        outputSchema: settingsOutput,
        annotations: READ_ONLY,
      },
      async () => toolResult(tenant, "get_company_settings", () => getSettings(tenant), settingsText)
    );

    // update_company_settings — admin only
    // Use when: an admin asks to change one of the settings.
    server.registerTool(
      "update_company_settings",
      {
        title: "Update Company Settings",
        description:
          "Admins only. Change one or more of your company's settings: currency, fiscalYearStartMonth or salesThreshold. Settings you leave out stay as they are. The change applies to everyone in the company, so confirm it with the user first. Changing the currency relabels amounts; it doesn't convert them. Members get a 403 error.",
        inputSchema: updateSettingsInput,
        outputSchema: settingsOutput,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true, // it replaces the old values
          idempotentHint: true, // the same change twice is the same as once
          openWorldHint: false,
        },
      },
      async (input) => toolResult(tenant, "update_company_settings", () => updateSettings(tenant, input), settingsText)
    );

    // invite_member — admin only
    // Use when: an admin asks to add a person to their company.
    server.registerTool(
      "invite_member",
      {
        title: "Invite Member",
        description:
          "Admins only. Invite a person to your company by email, as a member (default) or an admin. Confirm the address and role with the user first: an admin can change settings and remove people. The server sends no email, so pass on the page address in the answer; the person joins once they sign in there with that verified address and accept. Members get a 403 error.",
        inputSchema: inviteMemberInput,
        outputSchema: inviteMemberOutput,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false, // it only adds an invitation
          idempotentHint: false, // a second call is refused, not repeated
          openWorldHint: false, // nothing is sent outside this server
        },
      },
      async (input) => toolResult(tenant, "invite_member", () => inviteMember(tenant, input), inviteMemberText)
    );

    // remove_member — admin only
    // Use when: an admin asks to remove a person from their company.
    server.registerTool(
      "remove_member",
      {
        title: "Remove Member",
        description:
          "Admins only. Remove a person from your company by email. They lose access on their next call, and invitations they sent are canceled. Always confirm the exact person with the user before calling. You can't remove yourself. Members get a 403 error.",
        inputSchema: removeMemberInput,
        outputSchema: removeMemberOutput,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true, // it takes someone's access away
          idempotentHint: true, // removing twice leaves the same state
          openWorldHint: false,
        },
      },
      async (input) => toolResult(tenant, "remove_member", () => removeMember(tenant, input), removeMemberText)
    );

    // ----------------------------------------------------------
    // The sales tools. All three are read-only and scoped to the caller's
    // company: tenant.orgId (from the verified token) is passed to fixed SQL
    // as $1. None of them takes a company, a table name outside an enum, or SQL.
    // ----------------------------------------------------------

    // describe_schema — what tables exist and how they connect
    // Use when: the user asks what data there is, or how the design works.
    server.registerTool(
      "describe_schema",
      {
        title: "Describe Sales Schema",
        description:
          "Describe the sales database: each table's purpose, columns, primary key, foreign keys, unique and check constraints, and how many rows your company has. Use when the user asks what data is available, how tables relate, or why the design is normalized. Not for numbers about sales: use answer_business_question for those.",
        inputSchema: describeSchemaInput,
        outputSchema: describeSchemaOutput,
        annotations: READ_ONLY,
      },
      async (input) =>
        toolResult(tenant, "describe_schema", () => forTenant(tenant, (db) => describeSchema(db, tenant.orgId, input)), describeSchemaText)
    );

    // answer_business_question — one of ten fixed, reviewed queries
    // Use when: the user asks a sales question that one of the names covers.
    server.registerTool(
      "answer_business_question",
      {
        title: "Answer a Business Question",
        description:
          "Answer one of ten named sales questions for your company: monthly_revenue, top_products, top_customers, revenue_by_category, revenue_by_city, average_order_value, price_changes, inactive_customers, sales_by_weekday or slow_movers. Optionally limit to a date range (from, to) and choose how many rows the top and slow lists return. Use for any question about sales figures; pick the closest named question. It can't run other queries: if none fits, say so instead of guessing.",
        inputSchema: answerBusinessQuestionInput,
        outputSchema: answerBusinessQuestionOutput,
        annotations: READ_ONLY,
      },
      async (input) =>
        toolResult(
          tenant,
          "answer_business_question",
          () => forTenant(tenant, (db) => answerBusinessQuestion(db, tenant.orgId, input)),
          answerText
        )
    );

    // compare_designs — the same question on the flat sheet and the 3NF tables
    // Use when: the user asks why normalization matters or what the flat sheet gets wrong.
    server.registerTool(
      "compare_designs",
      {
        title: "Compare Flat and Normalized Designs",
        description:
          "Ask one revenue question (total_revenue, monthly_revenue, top_products, revenue_by_category or top_customers) of both the original flat spreadsheet (Stockroom's shared sample sheet) and your company's normalized tables, and report where the answers differ and which anomalies the flat design allows: cells listing several products, details repeated on every row, conflicting emails or categories. Use when the user asks why the data was normalized or what goes wrong in a flat spreadsheet. For real sales figures, use answer_business_question instead.",
        inputSchema: compareDesignsInput,
        outputSchema: compareDesignsOutput,
        annotations: READ_ONLY,
      },
      async (input) =>
        toolResult(tenant, "compare_designs", () => forTenant(tenant, (db) => compareDesigns(db, tenant.orgId, input)), compareText)
    );

    // list_orders — one page of orders, newest first
    // Use when: the user wants to see, find or page through individual orders.
    server.registerTool(
      "list_orders",
      {
        title: "List Orders",
        description:
          "List your company's orders, newest first, one page at a time: order number, date, customer (name and email), number of lines and total. Filter by date range (from, to), customer name or product name (both 'contains', not case-sensitive). Returns nextCursor when there are more: call again with the same filters and that cursor for the next page. For totals by month, product or customer, use get_sales_summary instead of paging through everything.",
        inputSchema: listOrdersInput,
        outputSchema: listOrdersOutput,
        annotations: READ_ONLY,
      },
      async (input) =>
        toolResult(tenant, "list_orders", () => forTenant(tenant, (db) => listOrders(db, tenant.orgId, input)), listOrdersText)
    );

    // get_sales_summary — totals grouped by month, product or customer
    // Use when: the user asks how much was sold, per period or per thing.
    server.registerTool(
      "get_sales_summary",
      {
        title: "Get Sales Summary",
        description:
          "Total your company's sales by month, product or customer, optionally within a date range: orders, units and revenue per group, plus a grand total. Returns up to 24 groups (default 12): the latest months, or the products and customers with the most revenue. Use for 'how much did we sell' questions; use list_orders to see individual orders.",
        inputSchema: salesSummaryInput,
        outputSchema: salesSummaryOutput,
        annotations: READ_ONLY,
      },
      async (input) =>
        toolResult(tenant, "get_sales_summary", () => forTenant(tenant, (db) => getSalesSummary(db, tenant.orgId, input)), salesSummaryText)
    );

    // create_order — record a new order and its lines in one transaction
    // Use when: the user asks to record, place or add an order.
    server.registerTool(
      "create_order",
      {
        title: "Create Order",
        description:
          "Record a new order for an existing customer of your company: the customer's email, an optional order date (default today, never in the future) and 1 to 20 lines of exact product name and quantity. Prices come from today's catalog and are copied onto the order. The order and all its lines are saved together or not at all. Confirm the customer, products and quantities with the user before calling: this adds a real order. If a name or email isn't found, nothing is saved and the error says what to check.",
        inputSchema: createOrderInput,
        outputSchema: createOrderOutput,
        annotations: {
          readOnlyHint: false, // it writes
          destructiveHint: false, // it only adds; it never changes or deletes existing orders
          idempotentHint: false, // calling twice records two orders
          openWorldHint: false, // only this server's database
        },
      },
      async (input) =>
        toolResult(
          tenant,
          "create_order",
          () => forTenant(tenant, (db) => createOrder(db, tenant.orgId, input), { write: true }),
          createOrderText
        )
    );

    return server;
  }
);

// The fetch handler — this is the only entry point Cloudflare calls.
// Routes: Better Auth's API and the OAuth discovery documents go to
// auth.handler, the sign-in pages to pages.ts, and everything else to the MCP
// handler, which only ever runs behind requireMcpAuth.
//
// requireMcpAuth checks the bearer token's signature (against our own JWKS),
// issuer, audience (it must be for MCP_RESOURCE, this server's /mcp) and expiry.
// With no token or a bad one it answers 401 with
//   WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource"
// which is how Claude and ChatGPT discover where to sign the user in.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    const result = await resolveTenant(claims);
    if (!result.ok) return result.response; // 403: valid token, but no longer a member
    const token = (request.headers.get("authorization") ?? "").replace(/^\S+\s+/, "");
    return handler.fetch(request, { authInfo: toAuthInfo(token, claims, result.tenant) });
  },
  { resource: MCP_RESOURCE },
);

// Browser-based MCP clients (the MCP Inspector, for example) call /mcp
// cross-origin. The MCP handler adds CORS headers to its own answers, but a
// 401 or 403 from the auth check never reaches it, so those get the same
// headers here, and WWW-Authenticate is exposed so the client can read where
// to sign in. Origin "*" is safe here because /mcp ignores cookies: only a
// bearer token the client holds can authorize a call.
function withMcpCors(response: Response): Response {
  if (response.headers.has("Access-Control-Allow-Origin")) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, mcp-session-id");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    const authPage = renderAuthPage(request);
    if (authPage) return authPage;
    if (pathname === "/mcp") {
      // A CORS preflight carries no token by design, so it goes straight to
      // the MCP handler, which answers it without running any tool.
      if (request.method === "OPTIONS") return handler.fetch(request);
      return withMcpCors(await protectedMcp(request));
    }
    return new Response("Not Found", { status: 404 });
  },
};
