// What list_orders returns. In a file of its own because the orders table
// (widgets/orders-table) uses the same type and must not pull in server code.
import { z } from "zod";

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
