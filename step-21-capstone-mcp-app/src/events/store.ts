// The events are the alerts themselves (src/tools/alert-rules.ts): there is no
// second list that could say something else. This is the SQL that reads them in
// the order of their place. It runs inside forTenant(), like all SQL here.
import type { Db } from "../db";
import { visible } from "../security/text";
import { STOCK } from "../tools/stock-store";
import { DEFINITIONS, type EventName } from "./definitions";

/**
 * $1 the company, $2 the kind, $3 the place, $4 the oldest time, $5 how many.
 * Only what still needs attention and nobody has read: "sugar is low" would be
 * untrue after it was refilled.
 */
const AFTER = `
  SELECT a.position, a.alert_number AS alert, to_char(a.raised_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "timestamp",
    CASE a.kind
      WHEN 'stock_low' THEN jsonb_build_object('product', s.product, 'unit', s.unit, 'stock', s.stock, 'reorderLevel', s."reorderLevel")
      WHEN 'order_waiting' THEN jsonb_build_object('order', a.order_number)
      WHEN 'order_late' THEN jsonb_build_object('order', a.order_number, 'expectedOn', o.expected_on)
      WHEN 'request_waiting' THEN jsonb_build_object('request', a.request_number, 'product', p.name, 'unit', p.unit, 'change', r.quantity)
    END AS data
  FROM alerts a
  LEFT JOIN (${STOCK}) s ON s.id = a.product_id
  LEFT JOIN purchase_orders o ON o.org_id = a.org_id AND o.order_number = a.order_number
  LEFT JOIN stock_requests r ON r.org_id = a.org_id AND r.request_number = a.request_number
  LEFT JOIN products p ON p.org_id = r.org_id AND p.product_id = r.product_id
  WHERE a.org_id = $1 AND a.kind = $2 AND a.position > $3 AND a.raised_at >= $4::timestamptz AND a.cleared_at IS NULL AND a.read_at IS NULL
  ORDER BY a.position LIMIT $5`;
const LATEST = "SELECT coalesce(max(position), 0)::int AS latest FROM alerts WHERE org_id = $1";
const TOO_OLD = `SELECT EXISTS (SELECT 1 FROM alerts WHERE org_id = $1 AND kind = $2 AND position > $3 AND raised_at < $4::timestamptz AND cleared_at IS NULL AND read_at IS NULL) AS skipped`;

export interface Occurrence {
  eventId: string;
  name: EventName;
  timestamp: string;
  data: Record<string, unknown>;
}
export interface Page {
  events: Occurrence[];
  /** What the app has now seen everything up to. */
  position: number;
  hasMore: boolean;
  /** Something the app hasn't seen was left out. */
  truncated: boolean;
}

/** The news of one kind after a place. null: start from now, so nothing yet. */
export async function newsAfter(db: Db, orgId: string, name: EventName, after: number | null, maxAgeMs: number | undefined, limit: number): Promise<Page> {
  // The last place first: what is added during this call is found by the next one.
  const [{ latest }] = await db.query<{ latest: number }>(LATEST, [orgId]);
  if (after === null) return { events: [], position: latest, hasMore: false, truncated: false };
  // A place we never gave out: the app can't have seen it, so say so.
  if (after > latest) return { events: [], position: latest, hasMore: false, truncated: true };

  const { kind, payload } = DEFINITIONS[name];
  const oldest = new Date(maxAgeMs === undefined ? 0 : Math.max(0, Date.now() - maxAgeMs)).toISOString();
  const [{ skipped }] = await db.query<{ skipped: boolean }>(TOO_OLD, [orgId, kind, after, oldest]);
  const rows = await db.query<{ position: number; alert: number; timestamp: string; data: Record<string, unknown> }>(AFTER, [orgId, kind, after, oldest, limit + 1]);
  const page = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  return {
    // The ID has the place in it: an alert that came back is a new event.
    events: page.map(({ position, alert, timestamp, data }) => ({ eventId: `alert-${alert}-${position}`, name, timestamp, data: visible(payload.parse({ alert, ...data })) })),
    position: hasMore ? page[page.length - 1].position : Math.max(latest, page.at(-1)?.position ?? 0),
    hasMore,
    truncated: skipped,
  };
}
