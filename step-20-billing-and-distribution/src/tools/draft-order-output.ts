// What the draft tools return. In a file of its own because the draft screen
// (widgets/order-draft) uses the same types and must not pull in server code.
import { z } from "zod";
import { createOrderOutput } from "./create-order-output";

export const draftOutput = z.object({
  empty: z.boolean(),
  customer: z.object({ name: z.string().nullable(), email: z.string() }).nullable(),
  orderDate: z.string().nullable(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number().int(), unitPrice: z.number().nullable(), amount: z.number().nullable() })),
  estimatedTotal: z.number(),
  missing: z.array(z.string()),
  expiresAt: z.string().nullable(),
});
export type DraftOutput = z.infer<typeof draftOutput>;

export const submitDraftOutput = createOrderOutput.extend({ draftCleared: z.boolean() });
export type SubmitDraftOutput = z.infer<typeof submitDraftOutput>;
