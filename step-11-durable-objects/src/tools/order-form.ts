// open_order_form: opens the order form in the chat, with the company's own
// customers and products to choose from. It only reads. The form saves by
// calling create_order, which checks everything again, so nothing here (or in
// the form) has to be trusted.
import { z } from "zod";
import type { Db } from "../db";
import type { OrderFormOutput } from "./order-form-output";

export { orderFormOutput } from "./order-form-output";

// Suggestions, not the whole catalog: a longer name can still be typed, and
// the answer stays small enough for a model's context.
const MOST = 100;

export const orderFormInput = z.object({
  customerEmail: z.string().trim().max(254).optional().describe("The customer's email, if the user already said who the order is for."),
  orderDate: z.iso.date().optional().describe("Order date, YYYY-MM-DD, if the user gave one. Leave out for today."),
  lines: z
    .array(
      z.object({
        product: z.string().trim().min(1).max(100).describe("The product's name, as the user gave it."),
        quantity: z.number().int().min(1).max(1000).describe("Units, 1 to 1000."),
      }),
    )
    .max(20)
    .optional()
    .describe("Products and quantities the user already mentioned. The user can change them in the form."),
});
export type OrderFormInput = z.infer<typeof orderFormInput>;

const CUSTOMERS = `
  SELECT name, email, count(*) OVER ()::int AS n FROM customers
  WHERE org_id = $1 ORDER BY name, email LIMIT ${MOST}`;
const PRODUCTS = `
  SELECT name, list_price::float8 AS "listPrice", count(*) OVER ()::int AS n FROM products
  WHERE org_id = $1 ORDER BY name LIMIT ${MOST}`;

export async function getOrderForm(db: Db, orgId: string, input: OrderFormInput): Promise<OrderFormOutput> {
  const customers = await db.query<{ name: string; email: string; n: number }>(CUSTOMERS, [orgId]);
  const products = await db.query<{ name: string; listPrice: number; n: number }>(PRODUCTS, [orgId]);
  return {
    customers: customers.map(({ name, email }) => ({ name, email })),
    totalCustomers: customers[0]?.n ?? 0,
    products: products.map(({ name, listPrice }) => ({ name, listPrice })),
    totalProducts: products[0]?.n ?? 0,
    draft: { customerEmail: input.customerEmail ?? null, orderDate: input.orderDate ?? null, lines: input.lines ?? [] },
  };
}

export function orderFormText(result: OrderFormOutput): string {
  if (result.totalCustomers === 0 || result.totalProducts === 0) {
    return "Your company has no customers or no products yet, so there is nothing to order.";
  }
  return (
    `The order form is ready, with ${result.totalCustomers} customers and ${result.totalProducts} products to choose from. ` +
    "Nothing is saved until the user presses Save order in it, so don't call create_order as well. " +
    "If the user can't see a form, ask for the customer's email, the products and the quantities, then call create_order."
  );
}
