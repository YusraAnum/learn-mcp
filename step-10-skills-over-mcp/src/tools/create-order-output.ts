// What create_order returns. In a file of its own because the order form
// (widgets/order-form) uses the same type and must not pull in server code.
import { z } from "zod";

export const createOrderOutput = z.object({
  orderNumber: z.string(),
  orderDate: z.string(),
  customer: z.string(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number().int(), unitPrice: z.number(), amount: z.number() })),
  total: z.number(),
});
export type CreateOrderOutput = z.infer<typeof createOrderOutput>;
