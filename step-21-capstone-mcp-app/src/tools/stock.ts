// The stock: what is there, what came in, what went out and why.
//
// An entry is only ever added (migration 0004). Who made it comes from the
// verified token: no tool has an input for a person (NOTES.md, decision 5).
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { confirmationToken } from "../security/question";
import { DATA_NOTICE, quoted } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, ToolInputError } from "./errors";
import { readOrder, stillToCome } from "./purchase-orders";
import type { Entries, History, RequestList, StockLine, StockList, StockRequest } from "./stock-output";
import { readAlerts, refreshAlerts } from "./alert-rules";
import { alertLines } from "./alerts";
import { amount, day, findProducts, items, type Item, nameReader, nextNumber, num, ORDERED_RULE, orderedWords, type Product, productName, quantity, reasonText, STOCK, today } from "./stock-store";
import { type Change, writeStock } from "./stock-write";

// --- get_stock_level, get_low_stock_products -----------------------------------

export const stockLevelInput = z.object({ product: productName });

export async function getStockLevel(tenant: TenantContext, { product }: z.infer<typeof stockLevelInput>): Promise<StockLine> {
  const [{ id: _id, ...found }] = await forTenant(tenant, (db) => findProducts(db, tenant.orgId, [product]));
  return found;
}

const STATUS_WORDS = { count_needed: "COUNT NEEDED", out: "OUT", critical: "CRITICAL", low: "LOW", near: "near the reorder level", ok: "ok" } as const;

export function stockLevelText(p: StockLine): string {
  const waiting = p.pending === 0 ? "" : ` A waiting request would change it by ${num(p.pending)}.`;
  const note = {
    count_needed: " More was sold than was recorded, so the shelf must be counted.",
    out: " It is out.",
    critical: ` It is almost out: the reorder level is ${num(p.reorderLevel)}.`,
    low: ` It is low: the reorder level is ${num(p.reorderLevel)}.`,
    near: ` It is getting near the reorder level, ${num(p.reorderLevel)}.`,
    ok: "",
  }[p.status];
  return `The record shows ${amount(p.stock, p.unit, p.product)}.${note}${waiting}${p.openOrders.length === 0 ? "" : ` Ordered: ${orderedWords(p)}.${ORDERED_RULE}`}${DATA_NOTICE}`;
}

export const stockListInput = z.object({
  show: z.enum(["low", "all"]).default("low").describe("low (default): to be counted, out, at or below the reorder level, or near it. all: every product."),
  supplier: z.string().trim().min(1).max(100).optional().describe("Only products of this usual supplier."),
  search: z.string().trim().min(1).max(100).optional().describe("Only products with this in their name."),
  after: z.string().max(120).regex(/^\d(\.\d{1,6})?\|./).optional().describe("For the next page: the nextAfter of the last answer."),
  limit: z.number().int().min(1).max(50).default(25).describe("Products per page, 1 to 50 (default 25)."),
});

/**
 * What needs the manager first. 0: count the shelf. 1: out. Then 2 and up: the
 * part of the reorder level that is left, so 5 of 15 comes before 8 of 20. 9: enough.
 */
const URGENCY = `CASE status WHEN 'count_needed' THEN 0 WHEN 'out' THEN 1 WHEN 'ok' THEN 9 ELSE 2 + round((stock / "reorderLevel")::numeric, 6) END::float8`;

export async function listStock(tenant: TenantContext, { show, supplier, search, after, limit }: z.infer<typeof stockListInput>): Promise<StockList> {
  // The place on the last page: how urgent its last product was, and its name.
  const [, urgency, name] = after === undefined ? [] : /^([\d.]+)\|(.+)$/.exec(after)!;
  const [rows, [counts]] = await forTenant(tenant, async (db) => [
    await db.query<Product & { total: number; urgency: number }>(
      `SELECT * FROM (SELECT *, count(*) OVER ()::int AS total FROM (SELECT *, ${URGENCY} AS urgency FROM (${STOCK}) s) u
                      WHERE ($2 = 'all' OR status <> 'ok') AND ($3::text IS NULL OR lower(supplier) = lower($3)) AND ($4::text IS NULL OR strpos(lower(product), lower($4)) > 0)) matching
       WHERE $5::float8 IS NULL OR (urgency, lower(product)) > ($5::float8, lower($6::text)) ORDER BY urgency, lower(product) LIMIT $7`,
      [tenant.orgId, show, supplier ?? null, search ?? null, urgency ?? null, name ?? null, limit + 1],
    ),
    await db.query<StockList["counts"]>(
      `SELECT count(*) FILTER (WHERE status NOT IN ('near', 'ok'))::int AS low, count(*) FILTER (WHERE status = 'near')::int AS near, count(*)::int AS "all" FROM (${STOCK}) s`,
      [tenant.orgId],
    ),
  ] as const);
  const last = rows[limit - 1];
  const products = rows.slice(0, limit).map(({ id: _id, total: _total, urgency: _urgency, ...line }) => line);
  return { products, total: rows[0]?.total ?? 0, counts, nextAfter: rows.length > limit ? `${last.urgency}|${last.product}` : null };
}

export function stockListText({ products, total, counts, nextAfter }: StockList): string {
  if (products.length === 0) return counts.low + counts.near === 0 ? `Nothing is low. The shop has ${counts.all} product(s).` : "No product matches.";
  const lines = products.map((p) => `- ${STATUS_WORDS[p.status]}: ${amount(p.stock, p.unit, p.product)}, reorder level ${num(p.reorderLevel)}${p.pending === 0 ? "" : `, a change of ${num(p.pending)} waiting for approval`}${p.openOrders.length === 0 ? "" : `. ${orderedWords(p)}`}`);
  return `${total} product(s), the most urgent first:\n${lines.join("\n")}${nextAfter === null ? "" : `\nMore: call again with after ${quoted(nextAfter)}.`}${products.some((p) => p.openOrders.length > 0) ? ORDERED_RULE : ""}${DATA_NOTICE}`;
}

// --- list_stock_history --------------------------------------------------------

export const historyInput = z.object({
  product: productName,
  from: z.iso.date().optional().describe("Only entries from this day on, YYYY-MM-DD."),
  before: z.number().int().positive().optional().describe("For older entries: the nextBefore of the last answer."),
  limit: z.number().int().min(1).max(50).default(20).describe("Entries per page, 1 to 50 (default 20)."),
});

export async function listHistory(tenant: TenantContext, { product, from, before, limit }: z.infer<typeof historyInput>): Promise<History> {
  const [found, rows] = await forTenant(tenant, async (db) => {
    const [p] = await findProducts(db, tenant.orgId, [product]);
    return [p, await db.query<History["entries"][number] & { id: number }>(
      `SELECT movement_id::float8 AS id, happened_on::text AS date, kind, quantity::float8 AS change, reason, entered_by AS "enteredBy", order_number AS "order"
       FROM stock_movements
       WHERE org_id = $1 AND product_id = $2 AND ($3::date IS NULL OR happened_on >= $3) AND ($4::bigint IS NULL OR movement_id < $4)
       ORDER BY movement_id DESC LIMIT $5`,
      [tenant.orgId, p.id, from ?? null, before ?? null, limit + 1],
    )] as const;
  });
  const name = await nameReader(tenant);
  const page = rows.slice(0, limit);
  return {
    product: found.product,
    unit: found.unit,
    entries: page.map(({ id: _id, ...entry }) => ({ ...entry, enteredBy: name(entry.enteredBy) })),
    nextBefore: rows.length > limit ? page[page.length - 1].id : null,
  };
}

const KIND_WORDS = { received: "received", sold: "sold", damaged: "damaged or expired", customer_return: "returned by a customer", supplier_return: "returned to the supplier", count_difference: "count difference" } as const;
const signed = (n: number) => (n > 0 ? `+${num(n)}` : num(n));

export function historyText(h: History): string {
  if (h.entries.length === 0) return `No entries for ${quoted(h.product)} match.${DATA_NOTICE}`;
  const lines = h.entries.map((e) => `- ${e.date}: ${signed(e.change)}, ${KIND_WORDS[e.kind]}${e.order === null ? "" : ` (order ${e.order})`}${e.reason === null ? "" : `, ${quoted(e.reason)}`}, by ${quoted(e.enteredBy)}`);
  return `Entries for ${quoted(h.product)} in ${quoted(h.unit)}, newest first:\n${lines.join("\n")}${h.nextBefore === null ? "" : `\nOlder entries: call again with before ${h.nextBefore}.`}${DATA_NOTICE}`;
}

// --- record_daily_sales ----------------------------------------------------------

export const dailySalesInput = z.object({
  sales: items.describe("Everything sold that day, one line for each product."),
  date: day,
  confirmationToken,
});
type DailySales = z.infer<typeof dailySalesInput>;

const NO_UNDO = "An entry can't be changed or deleted later.";

/** Adds entries, and answers with the stock as it is afterwards. */
async function addEntries(db: Db, tenant: TenantContext, kind: "sold" | "received", wanted: Item[], date: string, order: number | null): Promise<Entries> {
  const products = await findProducts(db, tenant.orgId, wanted.map((i) => i.product));
  const sign = kind === "sold" ? -1 : 1;
  await db.query(
    `INSERT INTO stock_movements (org_id, product_id, kind, quantity, happened_on, entered_by, order_number)
     SELECT $1, product_id, $2, quantity, $5, $6, $7 FROM unnest($3::bigint[], $4::numeric[]) AS added (product_id, quantity)`,
    [tenant.orgId, kind, products.map((p) => p.id), wanted.map((i) => sign * i.quantity), date, tenant.userId, order],
  );
  const after = await findProducts(db, tenant.orgId, wanted.map((i) => i.product));
  return { date, entries: after.map((p, i) => ({ product: p.product, unit: p.unit, quantity: wanted[i].quantity, stockNow: p.stock, status: p.status })), order: null };
}

export const dailySales: Change<DailySales, Entries> = {
  async question(db, tenant, { sales, date = today() }) {
    const products = await findProducts(db, tenant.orgId, sales.map((s) => s.product));
    const already = new Map((await db.query<{ id: number; sold: number }>(
      `SELECT product_id::float8 AS id, -sum(quantity)::float8 AS sold FROM stock_movements
       WHERE org_id = $1 AND kind = 'sold' AND happened_on = $2 AND product_id = ANY($3::bigint[]) GROUP BY product_id`,
      [tenant.orgId, date, products.map((p) => p.id)],
    )).map((row) => [row.id, row.sold]));
    const lines = products.flatMap((p, i) => {
      const sold = sales[i].quantity;
      const before = already.get(p.id);
      const missing = sold - Math.max(p.stock, 0);
      return [
        `- ${amount(sold, p.unit, p.product)}`,
        ...(before === undefined ? [] : [`  ${amount(before, p.unit, p.product)} sold is already recorded for this day. Is this the same entry again, or ${num(sold)} more? A yes adds ${num(sold)} more.`]),
        ...(missing > 0 ? [`  The record shows only ${num(p.stock)}, so ${num(missing)} more were sold than the record can explain. The stock becomes ${num(p.stock - sold)}, and the shelf must be counted.`] : []),
      ];
    });
    return { summary: `Record these sales for ${date}:\n${lines.join("\n")}\n${NO_UNDO}`, type: "save" };
  },
  async apply(db, tenant, { sales, date = today() }) {
    const saved = await addEntries(db, tenant, "sold", sales, date, null);
    // The shop records its sales every evening, so that is when the manager sees what is new.
    await refreshAlerts(db, tenant);
    return { ...saved, alerts: await readAlerts(db, tenant.orgId, false, 10) };
  },
};

export function entriesText(verb: string) {
  return ({ date, entries, order, alerts }: Entries): string => {
    const lines = entries.map((e) => `- ${amount(e.quantity, e.unit, e.product)}. Now ${num(e.stockNow)}${e.status === "ok" ? "" : `: ${STATUS_WORDS[e.status]}`}`);
    const count = entries.some((e) => e.status === "count_needed") ? "\nTell the user: where it says COUNT NEEDED, somebody must count the shelf and send the result with request_stock_adjustment, for the manager to approve." : "";
    return `${verb} on ${date}:\n${lines.join("\n")}${order === null ? "" : order.stillToCome.length === 0 ? `\nOrder ${order.number} is complete.` : `\nOrder ${order.number} is partially received. Still to come: ${order.stillToCome.map((i) => amount(i.quantity, i.unit, i.product)).join(", ")}.`}${count}${alerts === undefined || alerts.alerts.length === 0 ? "" : `\nUnread alerts for the manager:\n${alertLines(alerts)}\nTell the user in a sentence or two. When the manager says that they have seen them, call mark_alerts_read.`}${DATA_NOTICE}`;
  };
}

// --- receive_goods ---------------------------------------------------------------

export const receiveInput = z
  .object({
    order: z.number().int().positive().optional().describe("The number of the approved order these goods belong to. It may arrive in several parts."),
    items: items.optional().describe("What really arrived this time. Leave out only if everything that was still to come has arrived."),
    date: day,
    confirmationToken,
  })
  .refine((input) => input.order !== undefined || input.items !== undefined, "Give the order's number, the items, or both.");
type Received = z.infer<typeof receiveInput>;

/** What arrived, and how it compares with what was still to come. */
async function arrival(db: Db, tenant: TenantContext, input: Received) {
  if (input.order === undefined) return { arrived: input.items!, notes: [] as string[] };
  const order = await readOrder(db, tenant.orgId, input.order);
  if (order.status !== "approved" && order.status !== "partially_received") {
    throw new ToolInputError(`Order ${input.order} is ${order.status}, and goods can be received only on an approved order that isn't complete. Nothing was saved.`);
  }
  const expected = stillToCome(order);
  const arrived = input.items ?? expected.map(({ product, quantity }) => ({ product, quantity }));
  const came = new Map(arrived.map((i) => [i.product.toLowerCase(), i.quantity]));
  const ordered = new Map(order.items.map((i) => [i.product.toLowerCase(), i]));
  const before = order.items.filter((i) => i.received > 0).map((i) => `  ${num(i.received)} of ${quoted(i.product)} came before. Is this a new delivery?`);
  const missing = expected.flatMap((i) => {
    const rest = Math.round((i.quantity - (came.get(i.product.toLowerCase()) ?? 0)) * 1000) / 1000;
    return rest > 0 ? [`  ${num(rest)} of ${num(ordered.get(i.product.toLowerCase())!.quantity)} ${quoted(i.product)} are then still to come.`] : [];
  });
  const extra = arrived.flatMap((i) => {
    const line = ordered.get(i.product.toLowerCase());
    if (!line) return [`  ${quoted(i.product)} wasn't in the order.`];
    const more = Math.round((i.quantity - line.stillToCome) * 1000) / 1000;
    return more > 0 ? [`  That is ${num(more)} more of ${quoted(line.product)} than was still to come.`] : [];
  });
  const end = missing.length > 0 ? `Order ${input.order} stays open.` : `Order ${input.order} is then complete.`;
  return { arrived, notes: [...before, ...missing, ...extra, end] };
}

export const receiveGoods: Change<Received, Entries> = {
  async question(db, tenant, input) {
    const { arrived, notes } = await arrival(db, tenant, input);
    const products = await findProducts(db, tenant.orgId, arrived.map((i) => i.product));
    const lines = products.map((p, i) => `- ${amount(arrived[i].quantity, p.unit, p.product)}`);
    return { summary: `Record these goods as received on ${input.date ?? today()}:\n${[...lines, ...notes].join("\n")}\n${NO_UNDO}`, type: "save" };
  },
  async apply(db, tenant, input) {
    const { arrived } = await arrival(db, tenant, input);
    const date = input.date ?? today();
    const saved = await addEntries(db, tenant, "received", arrived, date, input.order ?? null);
    if (input.order === undefined) return saved;
    // The entries are in now, so the order itself says what is still to come.
    const rest = stillToCome(await readOrder(db, tenant.orgId, input.order));
    const status = rest.length > 0 ? "partially_received" : "received";
    await db.query("UPDATE purchase_orders SET status = $3, received_on = $4 WHERE org_id = $1 AND order_number = $2", [tenant.orgId, input.order, status, rest.length > 0 ? null : date]);
    return { ...saved, order: { number: input.order, status, stillToCome: rest } };
  },
};

// --- request_stock_adjustment, list_stock_requests, decide_stock_request -----------

export const adjustmentInput = z
  .object({
    product: productName,
    kind: z.enum(["damaged", "customer_return", "supplier_return", "count_difference"]).describe("damaged: broken or expired. customer_return: a customer brought it back. supplier_return: it went back to the supplier. count_difference: the shelf was counted."),
    quantity: quantity.optional().describe("How many were damaged or returned. Not for count_difference."),
    counted: z.number().min(0).max(100_000).multipleOf(0.001).optional().describe("Only for count_difference: how many are really on the shelf. The server works out the difference."),
    reason: reasonText.describe("Why, in the user's own words, e.g. 'the packets got wet'."),
    date: day,
  })
  .refine((i) => (i.kind === "count_difference" ? i.counted !== undefined && i.quantity === undefined : i.quantity !== undefined && i.counted === undefined), "Give counted for count_difference, and quantity for everything else.");

const REQUESTS = `
  SELECT r.request_number AS request, p.name AS product, p.unit, r.kind, r.quantity::float8 AS change, r.happened_on::text AS date, r.reason, r.status,
         r.requested_by AS "requestedBy", r.decided_by AS "decidedBy"
  FROM stock_requests r JOIN products p ON p.org_id = r.org_id AND p.product_id = r.product_id
  WHERE r.org_id = $1`;

async function readRequest(db: Db, orgId: string, request: number): Promise<StockRequest> {
  const [found] = await db.query<StockRequest>(`${REQUESTS} AND r.request_number = $2`, [orgId, request]);
  if (!found) throw new ToolInputError(`Your company has no request ${request}. Nothing was changed. list_stock_requests shows them.`);
  return found;
}

const named = (r: StockRequest, name: (id: string) => string): StockRequest => ({ ...r, requestedBy: name(r.requestedBy), decidedBy: r.decidedBy === null ? null : name(r.decidedBy) });

export async function requestAdjustment(tenant: TenantContext, input: z.infer<typeof adjustmentInput>): Promise<StockRequest> {
  const saved = await writeStock(tenant, async (db) => {
    const [product] = await findProducts(db, tenant.orgId, [input.product]);
    const change = input.kind === "count_difference" ? Math.round((input.counted! - product.stock) * 1000) / 1000 : input.kind === "customer_return" ? input.quantity! : -input.quantity!;
    if (change === 0) throw new ToolInputError(`The count is the same as the record (${num(product.stock)}), so there is no difference to send.`);
    const request = await nextNumber(db, tenant.orgId, "request");
    await db.query(
      "INSERT INTO stock_requests (org_id, request_number, product_id, kind, quantity, happened_on, reason, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      [tenant.orgId, request, product.id, input.kind, change, input.date ?? today(), input.reason, tenant.userId],
    );
    return readRequest(db, tenant.orgId, request);
  });
  return named(saved, await nameReader(tenant));
}

const requestLine = (r: StockRequest) => `request ${r.request}: ${signed(r.change)} ${quoted(r.product)}, ${KIND_WORDS[r.kind]}, ${r.date}, ${quoted(r.reason)}, by ${quoted(r.requestedBy)}`;
export const requestedText = (r: StockRequest): string => `Sent ${requestLine(r)}. The stock hasn't changed: a manager must approve it first.${DATA_NOTICE}`;

export const requestListInput = z.object({
  status: z.enum(["pending", "approved", "rejected"]).default("pending").describe("pending (default): still waiting for a manager."),
  limit: z.number().int().min(1).max(50).default(20),
});

export async function listRequests(tenant: TenantContext, { status, limit }: z.infer<typeof requestListInput>): Promise<RequestList> {
  const rows = await forTenant(tenant, (db) => db.query<StockRequest>(`${REQUESTS} AND r.status = $2 ORDER BY r.request_number DESC LIMIT $3`, [tenant.orgId, status, limit + 1]));
  const name = await nameReader(tenant);
  return { requests: rows.slice(0, limit).map((r) => named(r, name)), more: rows.length > limit };
}

export const requestListText = ({ requests, more }: RequestList): string =>
  requests.length === 0 ? "No requests match." : `${requests.map((r) => `- ${requestLine(r)} (${r.status})`).join("\n")}${more ? "\nThere are more: ask for a higher limit." : ""}${DATA_NOTICE}`;

export const decideRequestInput = z.object({
  request: z.number().int().positive().describe("The request's number, from list_stock_requests."),
  decision: z.enum(["approve", "reject"]),
  confirmationToken,
});
type Decision = z.infer<typeof decideRequestInput>;

export const decideRequest: Change<Decision, StockRequest> = {
  async question(db, tenant, { request, decision }) {
    requireAdmin(tenant, "decide_stock_request");
    const r = await readRequest(db, tenant.orgId, request);
    if (r.status !== "pending") throw new ToolInputError(`Request ${request} was already ${r.status}. Nothing was changed.`);
    const [product] = await findProducts(db, tenant.orgId, [r.product]);
    const effect = decision === "approve" ? `The stock goes from ${num(product.stock)} to ${num(product.stock + r.change)}. ${NO_UNDO}` : "The stock stays as it is, and the request is kept as rejected.";
    return { summary: `${decision === "approve" ? "Approve" : "Reject"} request ${request}: ${signed(r.change)} ${quoted(r.product)}, ${KIND_WORDS[r.kind]}, ${r.date}, ${quoted(r.reason)}. ${effect}`, type: decision };
  },
  async apply(db, tenant, { request, decision }) {
    await db.query("UPDATE stock_requests SET status = $3, decided_by = $4, decided_at = now() WHERE org_id = $1 AND request_number = $2 AND status = 'pending'", [tenant.orgId, request, decision === "approve" ? "approved" : "rejected", tenant.userId]);
    if (decision === "approve") {
      // The entry carries the name of the person who reported it. Who approved it is on the request.
      await db.query(
        `INSERT INTO stock_movements (org_id, product_id, kind, quantity, happened_on, reason, entered_by, request_number)
         SELECT org_id, product_id, kind, quantity, happened_on, reason, requested_by, request_number FROM stock_requests WHERE org_id = $1 AND request_number = $2`,
        [tenant.orgId, request],
      );
    }
    return named(await readRequest(db, tenant.orgId, request), await nameReader(tenant));
  },
};
export const decidedText = (r: StockRequest): string => `${r.status === "approved" ? "Approved, and the stock is changed" : "Rejected, and the stock is unchanged"}: ${requestLine(r)}.${DATA_NOTICE}`;
