// The MCP Events extension (io.modelcontextprotocol/events): events/list and
// events/poll. The SDK has no server side for it, so the methods are added here.
//
// Only poll: the AI app comes with its own sign-in and asks what is new, so the
// news goes to nobody else. Webhooks (this server calls an address that the app
// gives) are left out on purpose, see NOTES.md, decision 23.
//
// An app without this extension loses nothing: list_alerts shows the same alerts.
import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db";
import type { TenantContext } from "../tenant/context";
import { DEFINITIONS, EVENT_NAMES, isEventName } from "./definitions";
import { newsAfter } from "./store";

const EXTENSION = "io.modelcontextprotocol/events";
// The extension's own error numbers.
const HEADER_MISMATCH = -32020;
const NOT_FOUND = -32023;
const UNSUPPORTED = -32026;
const NEXT_POLL_MS = 60_000;

const noArguments = z.strictObject({});
const pollParams = z.object({
  name: z.string().max(100),
  arguments: noArguments.default({}), // so a company or a person can't be asked for
  cursor: z.string().max(100).nullish(),
  maxAgeMs: z.number().int().min(0).nullish(),
  maxEvents: z.number().int().min(1).nullish(),
});

/**
 * A cursor says "I have seen everything up to here". It is a place in ONE
 * company's own list, and the company comes from the token, so another
 * company's cursor is only a number here.
 */
function placeIn(cursor: string | null | undefined): number | null {
  if (cursor === null || cursor === undefined) return null;
  const match = /^p(\d{1,9})$/.exec(cursor);
  if (!match) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "That cursor is not one this server gave out. Use null to start from now.");
  return Number(match[1]);
}

export function registerEvents(server: McpServer, tenant: TenantContext, logError: (error: unknown) => void): void {
  // The extension looks under `extensions`; some apps look at `events` itself.
  server.server.registerCapabilities({ extensions: { [EXTENSION]: {} }, events: {} } as Parameters<typeof server.server.registerCapabilities>[0]);

  server.server.setRequestHandler("events/list", { params: z.object({}) }, async () => ({
    events: EVENT_NAMES.map((name) => {
      const { title, description, payload } = DEFINITIONS[name];
      return { name, title, description, delivery: ["poll"], inputSchema: z.toJSONSchema(noArguments), payloadSchema: z.toJSONSchema(payload) };
    }),
  }));

  // Nothing is stored for an app that polls: its cursor is its subscription.
  server.server.setRequestHandler("events/poll", { params: pollParams }, async (input) => {
    const { name, cursor, maxAgeMs, maxEvents } = input;
    if (!isEventName(name)) throw new ProtocolError(NOT_FOUND, "There is no event with that name. events/list shows them.", { kind: "event" });
    const after = placeIn(cursor);
    try {
      const { events, position, hasMore, truncated } = await forTenant(tenant, (db) => newsAfter(db, tenant.orgId, name, after, maxAgeMs ?? undefined, Math.min(maxEvents ?? 50, 100)));
      return { events, cursor: `p${position}`, truncated, hasMore, nextPollMs: hasMore ? 0 : NEXT_POLL_MS };
    } catch (error) {
      logError(error);
      throw new ProtocolError(ProtocolErrorCode.InternalError, "The news couldn't be reached just now. Please try again in a moment.");
    }
  });

  for (const [method, value] of [["events/stream", "push"], ["events/subscribe", "webhook"]]) {
    server.server.setRequestHandler(method, { params: z.looseObject({}) }, async () => {
      throw new ProtocolError(UNSUPPORTED, "This server gives its events by poll only. Call events/poll.", { feature: "deliveryMode", value });
    });
  }
}

/**
 * A 2026-07-28 client repeats the event's name in the Mcp-Name header, so a
 * gateway can apply rules without reading the body. If the two differ, a
 * gateway was told something untrue, so the request is refused. The SDK checks
 * this for its own methods, but doesn't know these.
 */
export async function eventHeaderProblem(request: Request): Promise<Response | null> {
  const method = request.headers.get("Mcp-Method") ?? "";
  const modern = (request.headers.get("MCP-Protocol-Version") ?? "") >= "2026-07-28";
  if (!modern || !method.startsWith("events/") || method === "events/list") return null;
  const body = await request.clone().json<{ id?: unknown; params?: { name?: unknown } }>().catch(() => null);
  if (body === null || decodeName(request.headers.get("Mcp-Name")) === body.params?.name) return null; // not JSON: the SDK says so
  return Response.json({ jsonrpc: "2.0", id: body.id ?? null, error: { code: HEADER_MISMATCH, message: "The Mcp-Name header is missing or differs from params.name." } }, { status: 400 });
}

function decodeName(header: string | null): string | null {
  const encoded = header?.match(/^=\?base64\?(.*)\?=$/)?.[1];
  if (encoded === undefined) return header;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
}
