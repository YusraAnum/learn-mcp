// What the week's dashboard answers (see stock-output.ts for why it is apart).
import { z } from "zod";
import { ORDER_STATUSES } from "./purchase-orders-output";
import { stockListOutput, stockRequest } from "./stock-output";

const goods = z.object({ product: z.string(), unit: z.string(), quantity: z.number() });

export const weekOutput = z.object({
  from: z.string(),
  to: z.string().describe("Today, in Pakistan."),
  sales: z.object({
    daysRecorded: z.number().int().describe("On how many of the 7 days any sales were recorded. Fewer than 7: the figures may be too low."),
    daysRecordedBefore: z.number().int().describe("The same for the 7 days before. 0: there is nothing to compare with."),
    products: z.array(
      goods.extend({
        before: z.number().describe("Sold in the 7 days before."),
        stock: z.number(),
        daysLeft: z.number().int().nullable().describe("For how many more days the stock lasts at this week's speed. null: none sold this week."),
      }),
    ).describe("The highest quantity first. Units differ, so never add the products together."),
    more: z.number().int().describe("How many products aren't listed."),
  }),
  low: stockListOutput.pick({ products: true, counts: true }),
  goods: z.object({
    received: z.array(goods.extend({ supplier: z.string().nullable().describe("null: it came without an order.") })),
    damaged: z.array(goods).describe("Only what a manager approved."),
    pending: z.array(stockRequest).describe("Waiting for a manager. Not in the stock yet."),
    morePending: z.boolean(),
  }),
  orders: z.object({
    counts: z.object({ waiting: z.number().int(), approved: z.number().int(), partiallyReceived: z.number().int(), late: z.number().int().describe("Approved or partly received, and the expected day has passed.") }),
    open: z.array(
      z.object({
        order: z.number().int(),
        supplier: z.string(),
        phone: z.string().nullable(),
        status: z.enum(ORDER_STATUSES),
        expectedOn: z.string().nullable(),
        late: z.boolean(),
        items: z.array(goods.extend({ received: z.number(), stillToCome: z.number() })),
      }),
    ).describe("Late ones first, then those that wait for approval."),
  }),
});
export type Week = z.infer<typeof weekOutput>;
