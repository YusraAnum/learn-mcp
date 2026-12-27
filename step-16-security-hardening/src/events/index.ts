// The MCP Events extension: events/list, events/poll, events/subscribe and
// events/unsubscribe. The SDK has no server side for it, so the methods are
// registered here, as tasks/* are in src/tasks/.
//
// Offered: poll (Claude Code) and webhook (ChatGPT). Not push: it needs one
// open connection per subscription, and every client that can use push can
// poll instead.
//
// Every method runs behind the same sign-in as the tools. The company and the
// person come from the token, so no parameter can name another company's events.
import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db";
import { requireWriteAllowance, userState } from "../state";
import { MAX_SUBSCRIPTIONS, type Subscription } from "../state/user-state";
import type { TenantContext } from "../tenant/context";
import { toEnvelope } from "../tenant/names";
import { ToolInputError } from "../tools/errors";
import { DEFINITIONS, EVENT_NAMES, isEventName, type EventFilter, type EventName } from "./definitions";
import { sendMessages } from "./messages";
import { eventsAfter, startingPoint } from "./outbox";
import { CALLBACK_ENDPOINT_ERROR, cursorOf, EVENTS_EXTENSION, HEADER_MISMATCH, NOT_FOUND, positionOf, RESOURCE_EXHAUSTED, UNSUPPORTED } from "./protocol";
import { callbackUrlProblem, secretKey, verifyReceiver } from "./webhook";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const MIN_TTL_MS = 5 * MINUTE;
export const DEFAULT_TTL_MS = DAY;
export const MAX_TTL_MS = 7 * DAY;
/** A webhook that starts from an old cursor is sent at most this much of the past. */
const MAX_REPLAY_MS = 7 * DAY;
const NEXT_POLL_MS = MINUTE;

const target = { name: z.string().max(100), arguments: z.record(z.string(), z.unknown()).default({}) };
const start = { cursor: z.string().max(100).nullish(), maxAgeMs: z.number().int().min(0).nullish() };
const pollParams = z.object({ ...target, ...start, maxEvents: z.number().int().min(1).nullish() });
const subscribeParams = z.object({
  ...target,
  ...start,
  delivery: z.object({ mode: z.string().max(20), url: z.string().max(2_000), secret: z.string().max(200) }),
  ttlMs: z.number().min(1).nullish(),
});
const unsubscribeParams = z.object({ ...target, delivery: z.object({ url: z.string().max(2_000) }) });

const invalid = (message: string) => new ProtocolError(ProtocolErrorCode.InvalidParams, message);

/** The event a request names, and its arguments once their schema has checked them. */
function subscriptionTo(params: { name: string; arguments: Record<string, unknown> }): { name: EventName; filter: EventFilter } {
  const { name } = params;
  if (!isEventName(name)) throw new ProtocolError(NOT_FOUND, "There is no event with that name. events/list shows them.", { kind: "event" });
  const filter = DEFINITIONS[name].input.safeParse(params.arguments);
  if (!filter.success) throw invalid(`The arguments don't fit ${name}: ${z.prettifyError(filter.error)}`);
  return { name, filter: filter.data };
}

function startPosition(cursor: string | null | undefined): number | null {
  if (cursor === null || cursor === undefined) return null;
  const position = positionOf(cursor);
  if (position === null) throw invalid("That cursor is not one this server gave out. Use null to start from now.");
  return position;
}

/** The same person, address, event and arguments always give the same ID, so subscribing again refreshes. */
export async function subscriptionId(tenant: { orgId: string; userId: string }, url: string, name: EventName, filter: EventFilter): Promise<string> {
  const key = JSON.stringify([tenant.orgId, tenant.userId, url, name, filter.minimumTotal ?? null]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  return `sub_${[...digest.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** What we grant: never longer than asked, except a minimum that stops constant refreshing. We never grant "for ever". */
function lifetime(ttlMs: number | null | undefined): number {
  if (ttlMs === undefined) return DEFAULT_TTL_MS;
  return ttlMs === null ? MAX_TTL_MS : Math.min(Math.max(ttlMs, MIN_TTL_MS), MAX_TTL_MS);
}

export function registerEvents(server: McpServer, tenant: TenantContext, logError: (error: unknown) => void): void {
  // `events` is where ChatGPT looks; the extension's own place is `extensions`.
  server.server.registerCapabilities({ extensions: { [EVENTS_EXTENSION]: {} }, events: {} } as Parameters<typeof server.server.registerCapabilities>[0]);

  const method = <S extends z.ZodObject>(name: string, params: S, run: (input: z.infer<S>) => Promise<Record<string, unknown>>) =>
    server.server.setRequestHandler(name, { params }, async (input) => {
      try {
        return await run(input as z.infer<S>);
      } catch (error) {
        if (error instanceof ProtocolError) throw error;
        logError(error);
        throw new ProtocolError(ProtocolErrorCode.InternalError, "Stockroom's events couldn't be reached just now. Please try again in a moment.");
      }
    });

  /** Subscribing makes us call an address, so it counts towards the user's limit of changes. */
  const takeAllowance = () =>
    requireWriteAllowance(tenant).catch((error: unknown) => {
      throw error instanceof ToolInputError ? new ProtocolError(RESOURCE_EXHAUSTED, error.message, { limit: "changes_per_minute" }) : error;
    });

  method("events/list", z.object({}), async () => ({
    events: EVENT_NAMES.map((name) => {
      const { title, description, input, payload } = DEFINITIONS[name];
      return { name, title, description, delivery: ["poll", "webhook"], inputSchema: z.toJSONSchema(input), payloadSchema: z.toJSONSchema(payload) };
    }),
  }));

  // Nothing is stored for a client that polls: its cursor is its subscription.
  method("events/poll", pollParams, async (input) => {
    const { name, filter } = subscriptionTo(input);
    const position = startPosition(input.cursor);
    const limit = Math.min(input.maxEvents ?? 50, 100);
    return forTenant(tenant, async (db) => {
      // Read first, so an event that arrives during this call is found by the next one.
      const from = await startingPoint(db, tenant.orgId, name, filter, position, input.maxAgeMs ?? undefined);
      const found = position === null ? [] : await eventsAfter(db, tenant.orgId, name, filter, from.position, limit + 1);
      const events = found.slice(0, limit);
      const hasMore = found.length > limit;
      const seen = events.at(-1)?.position ?? from.position;
      return {
        events: events.map(({ eventId, name, timestamp, data }) => ({ eventId, name, timestamp, data })),
        cursor: cursorOf(hasMore ? seen : Math.max(seen, from.latest)),
        truncated: from.truncated,
        hasMore,
        nextPollMs: hasMore ? 0 : NEXT_POLL_MS,
      };
    });
  });

  method("events/stream", z.object({ name: z.string().max(100) }), async () => {
    throw new ProtocolError(UNSUPPORTED, "This server delivers events by poll and webhook, not by push.", { feature: "deliveryMode", value: "push" });
  });

  method("events/subscribe", subscribeParams, async (input) => {
    const { name, filter } = subscriptionTo(input);
    const position = startPosition(input.cursor);
    const { mode, url, secret } = input.delivery;
    if (mode !== "webhook") throw new ProtocolError(UNSUPPORTED, "events/subscribe is for webhooks. To poll, call events/poll.", { feature: "deliveryMode", value: mode });
    const problem = callbackUrlProblem(url);
    if (problem) throw invalid(problem);
    if (!secretKey(secret)) throw invalid("delivery.secret must be whsec_ followed by the base64 of 24 to 64 random bytes.");
    await takeAllowance();

    const state = userState(tenant);
    const id = await subscriptionId(tenant, url, name, filter);
    if (!(await state.isVerified(url))) {
      const reason = await verifyReceiver({ id, url, secret, previousSecret: null });
      if (reason) throw new ProtocolError(CALLBACK_ENDPOINT_ERROR, "The callback address didn't confirm that it wants these events.", { reason });
      await state.markVerified(url);
    }

    const maxAgeMs = Math.min(input.maxAgeMs ?? MAX_REPLAY_MS, MAX_REPLAY_MS);
    const from = await forTenant(tenant, (db) => startingPoint(db, tenant.orgId, name, filter, position, maxAgeMs));
    const saved = await state.saveSubscription({ id, name, filter, url, secret, position: from.position, expiresAt: Date.now() + lifetime(input.ttlMs) });
    if (!saved.ok) throw new ProtocolError(RESOURCE_EXHAUSTED, `You already have ${MAX_SUBSCRIPTIONS} subscriptions. End one first.`, { limit: "subscriptions", max: MAX_SUBSCRIPTIONS });

    const { subscription, before } = saved;
    // Something may be waiting: from an old cursor, or since the receiver went down.
    if (subscription.position < from.latest) {
      await sendMessages([{ kind: "subscription", tenant: toEnvelope(tenant), subscriptionId: id }]).catch(logError); // the next event tries again
    }
    return {
      id,
      refreshBefore: new Date(subscription.expiresAt).toISOString(),
      cursor: cursorOf(subscription.position),
      truncated: before ? false : from.truncated,
      ...(before && { deliveryStatus: deliveryStatus(before) }),
    };
  });

  method("events/unsubscribe", unsubscribeParams, async (input) => {
    const { name, filter } = subscriptionTo(input);
    const removed = await userState(tenant).removeSubscription(await subscriptionId(tenant, input.delivery.url, name, filter));
    if (!removed) throw new ProtocolError(NOT_FOUND, "You have no such subscription.", { kind: "subscription" });
    return {};
  });
}

function deliveryStatus({ active, lastDeliveryAt, lastError, failedSince }: Subscription) {
  return {
    active,
    lastDeliveryAt: lastDeliveryAt === null ? null : new Date(lastDeliveryAt).toISOString(),
    lastError,
    ...(failedSince !== null && { failedSince: new Date(failedSince).toISOString() }),
  };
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
