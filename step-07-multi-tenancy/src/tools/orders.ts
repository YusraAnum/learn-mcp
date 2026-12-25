// list_orders: one page of the company's orders, newest first, with filters
// and a cursor for the next page. A page is small (20 by default, 50 at most)
// so thousands of orders never flood the model's context.
//
// Pagination is by keyset, not OFFSET: the cursor holds the last order's
// (date, id), and the next page starts strictly after it. That stays fast on
// page 100, and a new order arriving between pages can't shift or repeat rows.
import { z } from "zod";
import type { Db } from "../db";
import { ToolInputError } from "./errors";

export const listOrdersInput = z
  .object({
    from: z.iso.date().optional().describe("First order date to include, YYYY-MM-DD."),
    to: z.iso.date().optional().describe("Last order date to include, YYYY-MM-DD."),
    customer: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe("Only orders from customers whose name contains this text (not case-sensitive)."),
    product: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe("Only orders with at least one product whose name contains this text (not case-sensitive)."),
    limit: z.number().int().min(1).max(50).default(20).describe("Orders per page, 1 to 50 (default 20)."),
    cursor: z
      .string()
      .max(500)
      .optional()
      .describe("nextCursor from the previous page, to get the next one. Use it with the same filters; leave it out for the first page."),
  })
  .refine((input) => !input.from || !input.to || input.from <= input.to, {
    message: "from must be on or before to.",
    path: ["from"],
  });
export type ListOrdersInput = z.infer<typeof listOrdersInput>;

const orderSchema = z.object({
  orderNumber: z.string(),
  orderDate: z.string(),
  customer: z.string(),
  customerEmail: z.string(),
  lines: z.number().int(),
  total: z.number(),
});

export const listOrdersOutput = z.object({
  orders: z.array(orderSchema),
  totalMatching: z.number().int(),
  nextCursor: z.string().nullable(),
});
export type ListOrdersOutput = z.infer<typeof listOrdersOutput>;

// --- the cursor ------------------------------------------------------------
// Opaque to the model: base64url of the last row's position plus the filters
// it belongs to, so a cursor reused with other filters is refused instead of
// silently skipping or repeating orders.

const cursorSchema = z.object({ d: z.iso.date(), id: z.number().int().positive(), f: z.string() });

function filterKey(input: ListOrdersInput): string {
  return JSON.stringify([input.from ?? null, input.to ?? null, input.customer ?? null, input.product ?? null]);
}

function encodeCursor(d: string, id: number, input: ListOrdersInput): string {
  return btoa(JSON.stringify({ d, id, f: filterKey(input) })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeCursor(cursor: string, input: ListOrdersInput): { d: string; id: number } {
  let parsed: z.infer<typeof cursorSchema>;
  try {
    parsed = cursorSchema.parse(JSON.parse(atob(cursor.replace(/-/g, "+").replace(/_/g, "/"))));
  } catch {
    throw new ToolInputError("That cursor isn't valid. Call list_orders again without a cursor to start from the first page.");
  }
  if (parsed.f !== filterKey(input)) {
    throw new ToolInputError(
      "That cursor belongs to a list with different filters. Use the same from, to, customer and product as the page it came from, or start again without a cursor.",
    );
  }
  return { d: parsed.d, id: parsed.id };
}

// --- the queries -------------------------------------------------------------

/** % and _ are wildcards in ILIKE; escape them so a name is matched as typed. */
function contains(text: string | undefined): string | null {
  return text === undefined ? null : `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// $1 company, $2 from, $3 to, $4 customer pattern, $5 product pattern.
// org_id = $1 on every table is the second lock behind row-level security
// (and the query check in test/query-check.test.ts proves it is there).
const FILTERS = `
  WHERE o.org_id = $1
    AND o.order_date BETWEEN coalesce($2::date, '-infinity') AND coalesce($3::date, 'infinity')
    AND ($4::text IS NULL OR c.name ILIKE $4)
    AND ($5::text IS NULL OR EXISTS (
          SELECT 1 FROM order_items fi
          JOIN products fp ON fp.org_id = fi.org_id AND fp.product_id = fi.product_id
          WHERE fi.org_id = $1 AND fi.order_id = o.order_id AND fp.name ILIKE $5))`;

// $6, $7: the cursor position (null on the first page). $8: page size + 1,
// so one extra row tells us whether there is a next page.
const PAGE_SQL = `
  SELECT o.order_id::int AS id, o.order_number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
         c.name AS customer, c.email AS customer_email,
         count(i.product_id)::int AS lines,
         coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
  FROM orders o
  JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  LEFT JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
  ${FILTERS}
    AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::bigint))
  GROUP BY o.order_id, o.order_number, o.order_date, c.name, c.email
  ORDER BY o.order_date DESC, o.order_id DESC
  LIMIT $8`;

const COUNT_SQL = `
  SELECT count(*)::int AS n
  FROM orders o
  JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  ${FILTERS}`;

interface PageRow {
  id: number;
  order_number: string;
  order_date: string;
  customer: string;
  customer_email: string;
  lines: number;
  total: number;
}

export async function listOrders(db: Db, orgId: string, input: ListOrdersInput): Promise<ListOrdersOutput> {
  const after = input.cursor ? decodeCursor(input.cursor, input) : null;
  const filters = [orgId, input.from ?? null, input.to ?? null, contains(input.customer), contains(input.product)];

  const rows = await db.query<PageRow>(PAGE_SQL, [...filters, after?.d ?? null, after?.id ?? null, input.limit + 1]);
  const [{ n }] = await db.query<{ n: number }>(COUNT_SQL, filters);

  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    orders: page.map((r) => ({
      orderNumber: r.order_number,
      orderDate: r.order_date,
      customer: r.customer,
      customerEmail: r.customer_email,
      lines: r.lines,
      total: r.total,
    })),
    totalMatching: n,
    nextCursor: rows.length > input.limit && last ? encodeCursor(last.order_date, last.id, input) : null,
  };
}

/** One line per order, and how to get the next page. */
export function listOrdersText(result: ListOrdersOutput): string {
  if (result.orders.length === 0) {
    return result.totalMatching === 0
      ? "No orders match these filters in your company."
      : "No more orders: that was the last page.";
  }
  const lines = result.orders.map(
    (o) => `${o.orderNumber} · ${o.orderDate} · ${o.customer} · ${o.lines} line${o.lines === 1 ? "" : "s"} · ${o.total.toFixed(2)}`,
  );
  const more = result.nextCursor
    ? `More orders: call list_orders again with the same filters and cursor "${result.nextCursor}".`
    : "This is the last page.";
  return `${result.orders.length} of ${result.totalMatching} matching orders, newest first:\n${lines.join("\n")}\n${more}`;
}
