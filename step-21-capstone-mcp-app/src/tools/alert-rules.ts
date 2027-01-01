// When an alert is made, and when it ends (NOTES.md, decision 21).
//
// refreshAlerts() compares what needs attention now with the alerts that are
// open. It runs at the end of every change to the stock, the catalog or an
// order (src/tools/stock-write.ts), in the same transaction: no tool can forget
// it, and a change that isn't saved leaves no alert.
import type { Db } from "../db";
import { DAYS_BETWEEN } from "../reminders/schedule";
import type { Alert, AlertList } from "./stock-output";
import { STOCK, today } from "./stock-store";

/** $1 the company, $2 today. A product that never had any stock hasn't run out. */
const NOW = `
  SELECT 'stock_low' AS kind, id::bigint AS subject FROM (${STOCK}) s
  WHERE status NOT IN ('near', 'ok') AND EXISTS (SELECT 1 FROM stock_movements m WHERE m.org_id = $1 AND m.product_id = s.id)
  UNION ALL SELECT 'order_waiting', order_number FROM purchase_orders WHERE org_id = $1 AND status = 'waiting'
  UNION ALL SELECT 'order_late', order_number FROM purchase_orders WHERE org_id = $1 AND status IN ('approved', 'partially_received') AND expected_on < $2::date
  UNION ALL SELECT 'request_waiting', request_number FROM stock_requests WHERE org_id = $1 AND status = 'pending'`;
const SUBJECT = "coalesce(a.product_id, a.order_number, a.request_number)";
const IS_NOW = `EXISTS (SELECT 1 FROM now_true n WHERE n.kind = a.kind AND n.subject = ${SUBJECT})`;

// A late order is brought up again every second day, counted from the day after the
// expected one (decision 22). True when a new turn has come since this alert was read.
const turn = (day: string) => `(${day} - o.expected_on - 1) / ${DAYS_BETWEEN}`;
const NEXT_TURN = `EXISTS (SELECT 1 FROM purchase_orders o WHERE a.kind = 'order_late' AND o.org_id = $1 AND o.order_number = a.order_number
  AND ${turn("$2::date")} > ${turn("(a.read_at AT TIME ZONE 'Asia/Karachi')::date")})`;

// 1. What no longer needs attention ends. A decision was made by the manager,
//    who has therefore seen it. Anything else stays unread until they read it.
const CLEAR = `
  WITH now_true AS (${NOW})
  UPDATE alerts a SET cleared_at = now(),
    read_at = CASE WHEN a.kind IN ('order_waiting', 'request_waiting') THEN coalesce(a.read_at, now()) ELSE a.read_at END,
    read_by = CASE WHEN a.kind IN ('order_waiting', 'request_waiting') THEN coalesce(a.read_by, $3) ELSE a.read_by END
  WHERE a.org_id = $1 AND a.cleared_at IS NULL AND (NOT ${IS_NOW} OR ${NEXT_TURN})`;
// The last place in the company's list of news, which AI apps read from (src/events/store.ts).
const LAST_PLACE = "(SELECT coalesce(max(position), 0) FROM alerts WHERE org_id = $1)";
// 2. It is back before the last alert was read: that one is used again, in a new place.
const REOPEN = `
  WITH now_true AS (${NOW}), back AS (
    SELECT a.alert_number, row_number() OVER (ORDER BY a.alert_number) AS n FROM alerts a WHERE a.org_id = $1 AND a.cleared_at IS NOT NULL AND a.read_at IS NULL AND ${IS_NOW})
  UPDATE alerts a SET cleared_at = NULL, raised_at = now(), position = ${LAST_PLACE} + back.n FROM back WHERE a.org_id = $1 AND a.alert_number = back.alert_number`;
// 3. Everything else that is new gets an alert. An open one, read or not, means it isn't new.
const RAISE = `
  WITH now_true AS (${NOW})
  INSERT INTO alerts (org_id, alert_number, position, kind, product_id, order_number, request_number)
  SELECT $1, (SELECT coalesce(max(alert_number), 0) FROM alerts WHERE org_id = $1) + row_number() OVER (ORDER BY n.kind, n.subject), ${LAST_PLACE} + row_number() OVER (ORDER BY n.kind, n.subject), n.kind,
         CASE WHEN n.kind = 'stock_low' THEN n.subject END, CASE WHEN n.kind IN ('order_waiting', 'order_late') THEN n.subject END, CASE WHEN n.kind = 'request_waiting' THEN n.subject END
  FROM now_true n
  WHERE NOT EXISTS (SELECT 1 FROM alerts a WHERE a.org_id = $1 AND a.cleared_at IS NULL AND a.kind = n.kind AND ${SUBJECT} = n.subject)
  RETURNING kind, coalesce(product_id, order_number, request_number)::float8 AS subject`;

/** Whose change it is: a person, or the server itself. */
export interface Actor {
  orgId: string;
  userId: string;
}
export interface Raised {
  kind: Alert["kind"];
  subject: number;
}

/** Call under the company's lock, after the change. Returns the new alerts. Running it twice changes nothing. */
export async function refreshAlerts(db: Db, tenant: Actor): Promise<Raised[]> {
  await db.query(CLEAR, [tenant.orgId, today(), tenant.userId]);
  await db.query(REOPEN, [tenant.orgId, today()]);
  return db.query<Raised>(RAISE, [tenant.orgId, today()]);
}

/** The figures are read fresh each time, so an unread alert always shows today's stock. */
const ALERTS = `
  SELECT a.alert_number AS alert, a.kind, to_char(a.raised_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS at, a.cleared_at IS NULL AS open, a.read_at IS NOT NULL AS read,
    CASE WHEN s.id IS NOT NULL THEN json_build_object('product', s.product, 'unit', s.unit, 'stock', s.stock, 'reorderLevel', s."reorderLevel", 'openOrders', s."openOrders") END AS product,
    CASE WHEN o.order_number IS NOT NULL THEN json_build_object('order', o.order_number, 'supplier', u.name, 'phone', u.phone, 'expectedOn', o.expected_on) END AS "order",
    CASE WHEN r.request_number IS NOT NULL THEN json_build_object('request', r.request_number, 'product', p.name, 'unit', p.unit, 'change', r.quantity, 'reason', r.reason) END AS request,
    count(*) OVER ()::int AS total
  FROM alerts a
  LEFT JOIN (${STOCK}) s ON s.id = a.product_id
  LEFT JOIN purchase_orders o ON o.org_id = a.org_id AND o.order_number = a.order_number
  LEFT JOIN suppliers u ON u.org_id = o.org_id AND u.supplier_id = o.supplier_id
  LEFT JOIN stock_requests r ON r.org_id = a.org_id AND r.request_number = a.request_number
  LEFT JOIN products p ON p.org_id = r.org_id AND p.product_id = r.product_id
  WHERE a.org_id = $1 AND ($2 OR a.read_at IS NULL)
  ORDER BY a.read_at IS NOT NULL, a.raised_at DESC, a.alert_number LIMIT $3`;

/** The unread alerts, the newest first. With `all`, the read ones after them. */
export async function readAlerts(db: Db, orgId: string, all: boolean, limit: number): Promise<AlertList> {
  const rows = await db.query<Alert & { total: number }>(ALERTS, [orgId, all, limit]);
  const total = rows[0]?.total ?? 0;
  return { alerts: rows.map(({ total: _total, ...alert }) => alert), more: total - rows.length };
}
