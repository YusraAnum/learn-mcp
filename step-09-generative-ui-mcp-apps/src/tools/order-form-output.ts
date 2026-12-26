// What open_order_form returns: the choices and starting values of the order
// form (widgets/order-form), which uses the same type.
import { z } from "zod";

export const orderFormOutput = z.object({
  customers: z.array(z.object({ name: z.string(), email: z.string() })),
  totalCustomers: z.number().int(),
  products: z.array(z.object({ name: z.string(), listPrice: z.number() })),
  totalProducts: z.number().int(),
  draft: z
    .object({
      customerEmail: z.string().nullable(),
      orderDate: z.string().nullable(),
      lines: z.array(z.object({ product: z.string(), quantity: z.number().int() })),
    })
    .describe("What the form starts with. Not checked yet, and not saved."),
});
export type OrderFormOutput = z.infer<typeof orderFormOutput>;
