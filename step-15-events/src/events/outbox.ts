// The outbox: the SQL of the events table, and the step that hands its rows to
// the queue. Every function runs inside forTenant(), names the company in
// every statement, and has row-level security behind it.
import { forTenant, type Db, type TenantRoute } from "../db";
import type { TenantEnvelope } from "../tenant/names";
import { orderCreated, thresholdReached, type EventFilter, type EventName, type EventOccurrence } from "./definitions";
import { sendMessages } from "./messages";

export interface StoredEvent extends EventOccurrence {
  position: number;
}

// --- Recording ---------------------------------------------------------------

// One company's events are recorded one transaction at a time. The lock ends
// with the transaction, so positions appear in the order they were given out.
const LOCK_EVENTS = "SELECT pg_advisory_xact_lock(hashtextextended('events:' || $1, 0))";
const INSERT_EVENT = `
  INSERT INTO events (org_id, position, event_id, name, event_key, data, caused_by, request_id)
  SELECT $1, coalesce(max(position), 0) + 1, $2, $3, $4, $5::jsonb, $6, $7::uuid FROM events WHERE org_id = $1
  ON CONFLICT (org_id, event_key) DO NOTHING`;

async function record(db: Db, by: TenantEnvelope, name: EventName, key: string, data: Record<string, unknown>): Promise<void> {
  const eventId = `evt_${crypto.randomUUID().replaceAll("-", "")}`;
  await db.query(INSERT_EVENT, [by.orgId, eventId, name, `${name}:${key}`, JSON.stringify(data), by.userId, by.requestId]);
}

/** Call inside the transaction that saves the order, after its lines. */
export async function recordOrderCreated(db: Db, by: TenantEnvelope, order: { orderNumber: string; total: number; customer: string }): Promise<void> {
  await db.query(LOCK_EVENTS, [by.orgId]);
  await record(db, by, "order.created", order.orderNumber, orderCreated.parse({ orderId: order.orderNumber, total: order.total, customer: order.customer }));
}

const TARGET = 'SELECT monthly_sales_target::float8 AS "target" FROM company_playbooks WHERE org_id = $1';
const MONTH_CENTS = `
  SELECT coalesce(round(sum(i.quantity * i.unit_price) * 100), 0)::float8 AS cents
  FROM orders o JOIN order_items i ON i.org_id = $1 AND i.order_id = o.order_id
  WHERE o.org_id = $1 AND o.order_date >= $2::date AND o.order_date < $2::date + interval '1 month'`;

/** One saved order, as far as a month's total is concerned. */
export interface Sale {
  orderDate: string;
  amount: number;
}

/**
 * Call inside the transaction that saved these sales. Records an event for each
 * month they took past the target. The lock comes before the sum: two orders
 * saved at the same moment are added up one after the other, so exactly one of
 * them is the one that passes the target.
 */
export async function recordThresholds(db: Db, by: TenantEnvelope, sales: Sale[], today = new Date()): Promise<void> {
  const added = new Map<string, number>();
  for (const { orderDate, amount } of sales) {
    const month = orderDate.slice(0, 7);
    if (watchedMonths(today).includes(month)) added.set(month, (added.get(month) ?? 0) + Math.round(amount * 100));
  }
  if (added.size === 0) return;

  await db.query(LOCK_EVENTS, [by.orgId]);
  const [playbook] = await db.query<{ target: number | null }>(TARGET, [by.orgId]);
  if (!playbook?.target) return;
  const target = Math.round(playbook.target * 100);
  for (const [month, cents] of added) {
    const [{ cents: total }] = await db.query<{ cents: number }>(MONTH_CENTS, [by.orgId, `${month}-01`]);
    if (total < target || total - cents >= target) continue; // not there yet, or already past it before
    await record(db, by, "sales.threshold_reached", `${month}:${target}`, thresholdReached.parse({ month, total: total / 100, threshold: target / 100 }));
  }
}

/** This month and the one before it, in UTC like every order date. */
function watchedMonths(today: Date): string[] {
  const monthAt = (offset: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, 1)).toISOString().slice(0, 7);
  return [monthAt(0), monthAt(-1)];
}

// --- Handing over to the queue -------------------------------------------------

const UNPUBLISHED = `
  SELECT event_id AS "eventId", caused_by AS "userId", request_id AS "requestId" FROM events
  WHERE org_id = $1 AND published_at IS NULL ORDER BY position LIMIT 100`;
const MARK_PUBLISHED = "UPDATE events SET published_at = now() WHERE org_id = $1 AND event_id = ANY($2::text[]) AND published_at IS NULL";

/**
 * Puts every event of this company that isn't on the queue yet, there. Safe to
 * run twice, or at the same time as another: the worst case is a second message
 * for one event, which delivers nothing new (consumer.ts).
 */
export async function publishPending(route: TenantRoute): Promise<number> {
  let sent = 0;
  for (;;) {
    const rows = await forTenant(route, (db) => db.query<{ eventId: string; userId: string; requestId: string }>(UNPUBLISHED, [route.orgId]));
    if (rows.length === 0) return sent;
    await sendMessages(rows.map(({ eventId, userId, requestId }) => ({ kind: "event", tenant: { orgId: route.orgId, userId, requestId }, eventId })));
    // Marked after sending: if this fails they are sent again, never forgotten.
    await forTenant(route, (db) => db.query(MARK_PUBLISHED, [route.orgId, rows.map((r) => r.eventId)]), { write: true });
    sent += rows.length;
    if (rows.length < 100) return sent;
  }
}

// --- Reading -------------------------------------------------------------------

const COLUMNS = `position::int AS position, event_id AS "eventId", name, data,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "timestamp"`;
// The only filter so far. Only order.created offers it.
const MATCHES = "name = $2 AND ($3::numeric IS NULL OR (data->>'total')::numeric >= $3::numeric)";

const FIND = `SELECT ${COLUMNS} FROM events WHERE org_id = $1 AND event_id = $2`;
export async function findEvent(db: Db, orgId: string, eventId: string): Promise<StoredEvent | null> {
  return (await db.query<StoredEvent>(FIND, [orgId, eventId]))[0] ?? null;
}

const AFTER = `SELECT ${COLUMNS} FROM events WHERE org_id = $1 AND ${MATCHES} AND position > $4 ORDER BY position LIMIT $5`;
/** The next events a subscription is waiting for, oldest first. */
export function eventsAfter(db: Db, orgId: string, name: EventName, filter: EventFilter, position: number, limit: number): Promise<StoredEvent[]> {
  return db.query<StoredEvent>(AFTER, [orgId, name, filter.minimumTotal ?? null, position, limit]);
}

const START = `
  SELECT coalesce(max(position), 0)::int AS latest,
         coalesce(max(position) FILTER (WHERE created_at < $5::timestamptz), 0)::int AS "tooOld",
         count(*) FILTER (WHERE created_at < $5::timestamptz AND position > $4 AND ${MATCHES})::int AS skipped
  FROM events WHERE org_id = $1`;
/**
 * Where reading starts for a client that has seen everything up to `position`
 * (null: start from now) and wants nothing older than `maxAgeMs`. `truncated`
 * says that this leaves out events the client hasn't seen.
 */
export async function startingPoint(db: Db, orgId: string, name: EventName, filter: EventFilter, position: number | null, maxAgeMs?: number) {
  const cutoff = maxAgeMs === undefined ? null : new Date(Math.max(0, Date.now() - maxAgeMs)).toISOString();
  const [{ latest, tooOld, skipped }] = await db.query<{ latest: number; tooOld: number; skipped: number }>(START, [orgId, name, filter.minimumTotal ?? null, position ?? 0, cutoff]);
  if (position === null) return { position: latest, latest, truncated: false };
  // A position we never gave out: the client can't have seen it, so say so.
  if (position > latest) return { position: latest, latest, truncated: true };
  return { position: Math.max(position, tooOld), latest, truncated: skipped > 0 };
}

const RECENT = `
  SELECT ${COLUMNS} FROM events
  WHERE org_id = $1 AND ($2::text IS NULL OR name = $2)
    AND position > coalesce((SELECT e.position FROM events e WHERE e.org_id = $1 AND e.event_id = $3), 0)
  ORDER BY position DESC LIMIT $4`;
/** The newest events first, for list_recent_events. */
export function recentEvents(db: Db, orgId: string, input: { name?: EventName; after?: string; limit: number }): Promise<StoredEvent[]> {
  return db.query<StoredEvent>(RECENT, [orgId, input.name ?? null, input.after ?? null, input.limit]);
}
