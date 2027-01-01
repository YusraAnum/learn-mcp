// What the supplier and order tools answer (see stock-output.ts for why it is apart).
import { z } from "zod";

export const ORDER_STATUSES = ["waiting", "approved", "rejected", "partially_received", "received", "closed"] as const;

export const purchaseOrder = z.object({
  order: z.number().int(),
  supplier: z.string(),
  phone: z.string().nullable(),
  status: z.enum(ORDER_STATUSES).describe("waiting: for the manager's approval. partially_received: some goods are still to come. closed: the manager cancelled the rest."),
  orderedOn: z.string(),
  expectedOn: z.string().nullable(),
  receivedOn: z.string().nullable().describe("The day the last goods came."),
  createdBy: z.string(),
  decidedBy: z.string().nullable(),
  closedBy: z.string().nullable(),
  items: z.array(z.object({ product: z.string(), unit: z.string(), quantity: z.number().describe("Ordered."), received: z.number(), stillToCome: z.number(), cancelled: z.number() })),
});
export type PurchaseOrder = z.infer<typeof purchaseOrder>;
/** One thing that happened to an order. Times are the shop's own, in Pakistan. */
const orderEvent = z.object({
  event: z.enum(["written", "approved", "rejected", "received", "closed"]),
  by: z.string(),
  at: z.string().describe("YYYY-MM-DD, with the time when it is known."),
  goods: z.array(z.object({ product: z.string(), unit: z.string(), quantity: z.number() })).describe("What came. Empty for the other events."),
});

/** One order with what a manager needs to decide on it (NOTES.md, decision 16). */
export const orderCardOutput = purchaseOrder.extend({
  items: z.array(
    purchaseOrder.shape.items.element.extend({
      stock: z.number().describe("In the shop now."),
      reorderLevel: z.number(),
      dailySales: z.number().nullable().describe("null: no sales recorded."),
    }),
  ),
  likelyOn: z.string().nullable().describe("When the goods would come if the order were approved today, from the delivery days of its products. null: not set, or not waiting."),
  canDecide: z.boolean().describe("It waits, and this user is a manager."),
  history: z.array(orderEvent),
});
export type OrderCard = z.infer<typeof orderCardOutput>;

export const orderListOutput = z.object({ orders: z.array(purchaseOrder), more: z.boolean() });
export type OrderList = z.infer<typeof orderListOutput>;

export const supplierListOutput = z.object({
  suppliers: z.array(z.object({ name: z.string(), phone: z.string().nullable(), products: z.number().int() })),
});
export type SupplierList = z.infer<typeof supplierListOutput>;

export const reorderFormOutput = z.object({
  product: z.string(),
  unit: z.string(),
  stock: z.number(),
  reorderLevel: z.number(),
  dailySales: z.number().nullable().describe("The average of the last days with recorded sales. null: none recorded."),
  onOrder: z.number().describe("Ordered or waiting for approval, and not here yet."),
  deliveryDays: z.number().int().nullable().describe("How long the supplier takes. null: not set yet."),
  days: z.number().int().describe("How many days the stock should last after the delivery: the delivery time and the shop's spare days, or what the user asked for."),
  suggested: z.number().nullable().describe("null: nothing to suggest. why says the reason."),
  why: z.string(),
  warning: z.string().nullable().describe("Set when the stock may run out before the goods arrive. Tell the user."),
  supplier: z.string().nullable().describe("The usual one."),
  suppliers: z.array(z.string()),
});
export type ReorderForm = z.infer<typeof reorderFormOutput>;
