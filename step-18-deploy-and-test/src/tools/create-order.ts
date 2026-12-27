// create_order: records one order and its lines for the signed-in user's
// company, in ONE transaction, so an order is never saved without its lines.
//
// - The customer is named by email and each product by its exact catalog
//   name: both are unique within a company, and the model can read them
//   from list_orders and describe_schema. Internal IDs never leave the server.
// - The price is NOT an input. Each line's unit_price is copied in SQL from
//   products.list_price at the moment of the order, as designed in step 5:
//   the order keeps the price paid even when the catalog changes later.
// - The company is never an input either. org_id comes from the verified
//   token (forTenant), and row-level security refuses any other.
import { z } from "zod";
import type { Db } from "../db";
import { recordOrderCreated, recordThresholds } from "../events/outbox";
import { DATA_NOTICE, quoted } from "../security/text";
import { confirmationToken, type Question } from "../security/question";
import type { TenantEnvelope } from "../tenant/names";
import { ToolInputError } from "./errors";
import type { CreateOrderOutput } from "./create-order-output";

export { createOrderOutput } from "./create-order-output";
export type { CreateOrderOutput } from "./create-order-output";

export const createOrderInput = z
  .object({
    customerEmail: z
      .email()
      .max(254)
      .describe("Email of an existing customer of your company (as list_orders shows it)."),
    orderDate: z.iso
      .date()
      .optional()
      .describe("Order date, YYYY-MM-DD. Leave out for today (UTC). Can't be in the future."),
    lines: z
      .array(
        z.object({
          product: z.string().trim().min(1).max(100).describe("The product's exact name in your catalog, e.g. 'Arabica Coffee Beans 1kg'."),
          quantity: z.number().int().min(1).max(1000).describe("Units ordered, 1 to 1000."),
        }),
      )
      .min(1)
      .max(20)
      .describe("1 to 20 lines, each a different product. Prices come from the catalog, not from here.")
      .refine((lines) => new Set(lines.map((l) => l.product.toLowerCase())).size === lines.length, {
        message: "Each product may appear on only one line; add the quantities together instead.",
      }),
    confirmationToken,
  })
  .refine((input) => !input.orderDate || input.orderDate <= todayUtc(), {
    message: "orderDate can't be in the future.",
    path: ["orderDate"],
  });
export type CreateOrderInput = z.infer<typeof createOrderInput>;

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

// Every statement names the company ($1), behind row-level security.
const FIND_CUSTOMER = "SELECT customer_id::int AS id, name FROM customers WHERE org_id = $1 AND email = $2";
const FIND_PRODUCTS = `
  SELECT product_id::int AS id, name, list_price::float8 AS price FROM products
  WHERE org_id = $1 AND lower(name) = ANY($2::text[])`;
// One order number at a time per company: a transaction-scoped lock, released at COMMIT.
export const LOCK_NUMBERS = "SELECT pg_advisory_xact_lock(hashtextextended('orders:' || $1, 0))";
const NEXT_NUMBER = `
  SELECT coalesce(max((regexp_match(order_number, '^SO-' || $2 || '-(\\d+)$'))[1]::int), 0) + 1 AS n
  FROM orders WHERE org_id = $1`;
const INSERT_ORDER = `
  INSERT INTO orders (org_id, order_number, customer_id, order_date, draft_id)
  VALUES ($1, $2, $3, $4, $5) RETURNING order_id::int AS id`;
// unit_price is copied from the catalog here, in the same statement.
const INSERT_LINES = `
  INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
  SELECT $1, $2, p.product_id, l.quantity, p.list_price
  FROM unnest($3::bigint[], $4::int[]) AS l(product_id, quantity)
  JOIN products p ON p.org_id = $1 AND p.product_id = l.product_id
  RETURNING product_id::int AS id, quantity, unit_price::float8 AS unit_price`;

/**
 * Looks up what the caller named, or says what isn't there. A missing row and
 * another company's row look exactly the same from here, so the message can't
 * reveal which.
 */
async function lookUp(db: Db, orgId: string, input: CreateOrderInput) {
  const email = input.customerEmail.toLowerCase();
  const [customer] = await db.query<{ id: number; name: string }>(FIND_CUSTOMER, [orgId, email]);
  const products = await db.query<{ id: number; name: string; price: number }>(FIND_PRODUCTS, [orgId, input.lines.map((l) => l.product.toLowerCase())]);
  const byName = new Map(products.map((p) => [p.name.toLowerCase(), p]));
  const missing = input.lines.filter((l) => !byName.has(l.product.toLowerCase())).map((l) => l.product);

  const problems: string[] = [];
  if (!customer) problems.push(`No customer with the email ${email} in your company.`);
  if (missing.length) problems.push(`No product named ${missing.map((m) => `"${m}"`).join(", ")} in your company's catalog.`);
  if (problems.length) {
    throw new ToolInputError(
      `${problems.join(" ")} Nothing was saved. Check the spelling: list_orders shows customer emails, and answer_business_question (top_products or slow_movers) shows product names.`,
    );
  }
  return { customer, products, lines: input.lines.map((l) => ({ ...byName.get(l.product.toLowerCase())!, quantity: l.quantity })) };
}

const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

/** What the user agrees to before an order is saved: no tool can delete one. */
export async function orderQuestion(db: Db, orgId: string, input: CreateOrderInput): Promise<Question> {
  const { customer, lines } = await lookUp(db, orgId, input);
  const list = lines.map((l) => `- ${l.quantity} × ${quoted(l.name)} at ${l.price.toFixed(2)}`).join("\n");
  const total = lines.reduce((sum, l) => sum + l.quantity * l.price, 0);
  return {
    summary: `Save a new order for ${quoted(customer.name)} (${input.customerEmail.toLowerCase()}), dated ${input.orderDate ?? todayUtc()}:\n${list}\nTotal ${money(total)}. It is a real order, and no tool can delete it.`,
    type: "save",
  };
}

/**
 * Runs inside forTenant(..., { write: true }): every statement here commits together or not at all.
 * That includes its events (src/events/), so an order that is rolled back never has one.
 * `by` is who creates it: the events carry that envelope.
 * `draftId` is set only by submit_draft, so submitting twice can't save twice (migration 0011).
 */
export async function createOrder(db: Db, by: TenantEnvelope, input: CreateOrderInput, draftId: string | null = null): Promise<CreateOrderOutput> {
  const { orgId } = by;
  const orderDate = input.orderDate ?? todayUtc();

  // 1. Look up what the caller named.
  const { customer, products, lines: wanted } = await lookUp(db, orgId, input);

  // 2. The next order number for this year, under the company's lock.
  await db.query(LOCK_NUMBERS, [orgId]);
  const year = orderDate.slice(0, 4);
  const [{ n }] = await db.query<{ n: number }>(NEXT_NUMBER, [orgId, year]);
  const orderNumber = `SO-${year}-${String(n).padStart(4, "0")}`;

  // 3. The order, then its lines.
  const [order] = await db.query<{ id: number }>(INSERT_ORDER, [orgId, orderNumber, customer.id, orderDate, draftId]);
  const lineIds = wanted.map((l) => l.id);
  const saved = await db.query<{ id: number; quantity: number; unit_price: number }>(INSERT_LINES, [
    orgId,
    order.id,
    lineIds,
    input.lines.map((l) => l.quantity),
  ]);
  if (saved.length !== input.lines.length) {
    // Can't happen after step 1; if it does, throwing rolls the order back too.
    throw new Error("create_order saved fewer lines than it was given");
  }

  const nameById = new Map(products.map((p) => [p.id, p.name]));
  const lines = saved.map((s) => ({
    product: nameById.get(s.id) ?? "",
    quantity: s.quantity,
    unitPrice: s.unit_price,
    amount: Math.round(s.quantity * s.unit_price * 100) / 100,
  }));
  const total = Math.round(lines.reduce((sum, l) => sum + l.amount, 0) * 100) / 100;

  // 4. What happened, for whoever subscribed.
  await recordOrderCreated(db, by, { orderNumber, total, customer: customer.name });
  await recordThresholds(db, by, [{ orderDate, amount: total }]);
  return { orderNumber, orderDate, customer: customer.name, lines, total };
}

export function createOrderText(result: CreateOrderOutput): string {
  const lines = result.lines.map((l) => `- ${l.quantity} × ${quoted(l.product)} at ${l.unitPrice.toFixed(2)} = ${l.amount.toFixed(2)}`);
  return `Saved order ${result.orderNumber} for ${quoted(result.customer)} on ${result.orderDate}:\n${lines.join("\n")}\nTotal ${result.total.toFixed(2)} (prices from the catalog today).${DATA_NOTICE}`;
}
