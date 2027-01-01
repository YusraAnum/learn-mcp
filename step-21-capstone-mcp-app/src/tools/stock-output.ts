// What the stock tools answer. Apart from the tools, so that a screen can take
// the types without taking server code (ARCHITECTURE.md, rule 4).
import { z } from "zod";

/**
 * The most urgent first (NOTES.md, decision 13).
 * count_needed: more was sold than the record had, so somebody must count the shelf.
 * critical: a third of the reorder level or less. low: at the reorder level or below.
 * near: at most a quarter above it.
 */
export const STOCK_STATUSES = ["count_needed", "out", "critical", "low", "near", "ok"] as const;
export const KINDS = ["received", "sold", "damaged", "customer_return", "supplier_return", "count_difference"] as const;

export const stockLine = z.object({
  product: z.string(),
  unit: z.string(),
  stock: z.number().describe("The total of all entries. Below 0: more was sold than was recorded."),
  reorderLevel: z.number(),
  status: z.enum(STOCK_STATUSES),
  pending: z.number().describe("The change that waiting requests would make. Not in stock yet."),
  openOrders: z
    .array(z.object({ order: z.number().int(), quantity: z.number().describe("Still to come."), waiting: z.boolean().describe("true: a manager must approve it first.") }))
    .describe("Goods already ordered and not here yet. Never advise a new order without telling the user about these."),
  supplier: z.string().nullable(),
});
export type StockLine = z.infer<typeof stockLine>;

export const stockListOutput = z.object({
  products: z.array(stockLine),
  total: z.number().int().describe("How many match, on all pages."),
  counts: z.object({
    low: z.number().int().describe("Products at or below their reorder level, out, or to be counted."),
    near: z.number().int().describe("Products a little above it."),
    all: z.number().int(),
  }).describe("For the whole shop, whatever was searched."),
  nextAfter: z.string().nullable().describe("Pass as after for the next page. null: this is the last."),
});
export type StockList = z.infer<typeof stockListOutput>;

export const historyOutput = z.object({
  product: z.string(),
  unit: z.string(),
  entries: z.array(z.object({
    date: z.string(),
    kind: z.enum(KINDS),
    change: z.number(),
    reason: z.string().nullable(),
    enteredBy: z.string(),
    order: z.number().int().nullable(),
  })),
  nextBefore: z.number().int().nullable().describe("Pass as before for older entries. null: there are none."),
});
export type History = z.infer<typeof historyOutput>;

export const alert = z.object({
  alert: z.number().int().describe("The alert's number, for mark_alerts_read."),
  kind: z.enum(["stock_low", "order_waiting", "order_late", "request_waiting"]),
  at: z.string().describe("When it started, in Pakistan."),
  open: z.boolean().describe("false: it no longer needs attention, e.g. the stock was refilled."),
  read: z.boolean().describe("The manager has seen it."),
  product: stockLine.pick({ product: true, unit: true, stock: true, reorderLevel: true, openOrders: true }).nullable().describe("For stock_low: the stock as it is now."),
  order: z.object({ order: z.number().int(), supplier: z.string(), phone: z.string().nullable(), expectedOn: z.string().nullable() }).nullable(),
  request: z.object({ request: z.number().int(), product: z.string(), unit: z.string(), change: z.number(), reason: z.string() }).nullable(),
});
export type Alert = z.infer<typeof alert>;
export const alertList = z.object({ alerts: z.array(alert), more: z.number().int().describe("How many others there are.") });
export type AlertList = z.infer<typeof alertList>;

export const entriesOutput = z.object({
  date: z.string(),
  entries: z.array(z.object({ product: z.string(), unit: z.string(), quantity: z.number(), stockNow: z.number(), status: z.enum(STOCK_STATUSES) })),
  order: z
    .object({ number: z.number().int(), status: z.string(), stillToCome: z.array(z.object({ product: z.string(), unit: z.string(), quantity: z.number() })) })
    .nullable()
    .describe("The order these goods belong to, as it is now."),
  alerts: alertList.optional().describe("After the day's sales: what the manager hasn't seen yet."),
});
export type Entries = z.infer<typeof entriesOutput>;

export const stockRequest = z.object({
  request: z.number().int(),
  product: z.string(),
  unit: z.string(),
  kind: z.enum(KINDS),
  change: z.number(),
  date: z.string(),
  reason: z.string(),
  status: z.enum(["pending", "approved", "rejected"]),
  requestedBy: z.string(),
  decidedBy: z.string().nullable(),
});
export type StockRequest = z.infer<typeof stockRequest>;
export const requestListOutput = z.object({ requests: z.array(stockRequest), more: z.boolean() });
export type RequestList = z.infer<typeof requestListOutput>;
