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
  safetyStock: z.number().nullable(),
  days: z.number().int().describe("How many days the stock should last after the delivery."),
  suggested: z.number().nullable().describe("null: nothing to suggest. why says the reason."),
  why: z.string(),
  warning: z.string().nullable().describe("Set when the stock may run out before the goods arrive. Tell the user."),
  supplier: z.string().nullable().describe("The usual one."),
  suppliers: z.array(z.string()),
});
export type ReorderForm = z.infer<typeof reorderFormOutput>;
