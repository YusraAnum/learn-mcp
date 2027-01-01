// The catalog: suppliers, products and their reorder levels. Managers change it.
import { z } from "zod";
import { forTenant } from "../db";
import { confirmationToken } from "../security/question";
import { DATA_NOTICE, quoted, VISIBLE_LINE } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, ToolInputError } from "./errors";
import type { SupplierList } from "./purchase-orders-output";
import type { StockLine } from "./stock-output";
import { type Change, findProducts, findSupplier, level, num, productName, supplierName, today, unitName } from "./stock-store";

// --- list_suppliers, save_supplier -------------------------------------------

export async function listSuppliers(tenant: TenantContext): Promise<SupplierList> {
  const suppliers = await forTenant(tenant, (db) =>
    db.query<SupplierList["suppliers"][number]>(
      `SELECT s.name, s.phone, (SELECT count(*)::int FROM products p WHERE p.org_id = s.org_id AND p.supplier_id = s.supplier_id) AS products
       FROM suppliers s WHERE s.org_id = $1 ORDER BY lower(s.name) LIMIT 200`,
      [tenant.orgId],
    ),
  );
  return { suppliers };
}
export const supplierListText = ({ suppliers }: SupplierList): string =>
  suppliers.length === 0 ? "No suppliers yet." : `${suppliers.map((s) => `- ${quoted(s.name)}, ${s.phone === null ? "no phone number" : quoted(s.phone)}, usual supplier of ${s.products} product(s)`).join("\n")}${DATA_NOTICE}`;

export const saveSupplierInput = z.object({
  name: z.string().trim().min(1).max(100).regex(VISIBLE_LINE).describe("The supplier's name. If it exists already, its phone number is changed."),
  phone: z.string().trim().regex(/^\+?[0-9][0-9 ()-]{5,28}$/, "Give a phone number.").describe("Phone number, e.g. '0300 1234567'."),
  confirmationToken,
});
export const savedSupplierOutput = z.object({ name: z.string(), phone: z.string(), created: z.boolean() });

export const saveSupplier: Change<z.infer<typeof saveSupplierInput>, z.infer<typeof savedSupplierOutput>> = {
  async question(db, tenant, { name, phone }) {
    requireAdmin(tenant, "save_supplier");
    const [old] = await db.query<{ name: string; phone: string | null }>("SELECT name, phone FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)", [tenant.orgId, name]);
    if (!old) return null; // a new one replaces nothing
    return { summary: `Change the phone number of supplier ${quoted(old.name)} from ${old.phone === null ? "none" : quoted(old.phone)} to ${quoted(phone)}.`, type: "save" };
  },
  async apply(db, tenant, { name, phone }) {
    const [changed] = await db.query<{ name: string }>("UPDATE suppliers SET phone = $3 WHERE org_id = $1 AND lower(name) = lower($2) RETURNING name", [tenant.orgId, name, phone]);
    if (!changed) await db.query("INSERT INTO suppliers (org_id, name, phone) VALUES ($1, $2, $3)", [tenant.orgId, name, phone]);
    return { name: changed?.name ?? name, phone, created: !changed };
  },
};
export const savedSupplierText = (s: z.infer<typeof savedSupplierOutput>): string => `${s.created ? "Added" : "Changed"} supplier ${quoted(s.name)}, ${quoted(s.phone)}.${DATA_NOTICE}`;

// --- save_product --------------------------------------------------------------

export const saveProductInput = z.object({
  name: productName,
  unit: unitName,
  supplier: supplierName.optional().describe("The usual supplier, as list_suppliers shows it. Left out: none for a new product, unchanged for an existing one."),
  openingStock: level.optional().describe("Only for a new product: how many are on the shelf now."),
  confirmationToken,
});

export const saveProduct: Change<z.infer<typeof saveProductInput>, StockLine> = {
  async question(db, tenant, input) {
    requireAdmin(tenant, "save_product");
    if (input.supplier) await findSupplier(db, tenant.orgId, input.supplier);
    const [old] = await db.query<{ name: string; unit: string }>("SELECT name, unit FROM products WHERE org_id = $1 AND lower(name) = lower($2)", [tenant.orgId, input.name]);
    if (!old) return null;
    if (input.openingStock !== undefined) throw new ToolInputError(`${quoted(old.name)} exists already, so it has no opening stock. Nothing was saved. After a count, use request_stock_adjustment.`);
    return { summary: `Change product ${quoted(old.name)}: counted in ${quoted(input.unit)} (now ${quoted(old.unit)})${input.supplier ? `, usual supplier ${quoted(input.supplier)}` : ""}. The quantities stay as they are.`, type: "save" };
  },
  async apply(db, tenant, input) {
    const supplier = input.supplier ? (await findSupplier(db, tenant.orgId, input.supplier)).id : null;
    const changed = await db.query("UPDATE products SET unit = $3, supplier_id = coalesce($4, supplier_id) WHERE org_id = $1 AND lower(name) = lower($2) RETURNING 1", [tenant.orgId, input.name, input.unit, supplier]);
    if (changed.length === 0) {
      const [{ id }] = await db.query<{ id: string }>("INSERT INTO products (org_id, name, unit, supplier_id) VALUES ($1, $2, $3, $4) RETURNING product_id AS id", [tenant.orgId, input.name, input.unit, supplier]);
      if (input.openingStock) {
        await db.query("INSERT INTO stock_movements (org_id, product_id, kind, quantity, happened_on, reason, entered_by) VALUES ($1, $2, 'count_difference', $3, $4, 'Opening stock', $5)", [tenant.orgId, id, input.openingStock, today(), tenant.userId]);
      }
    }
    const [{ id: _id, ...saved }] = await findProducts(db, tenant.orgId, [input.name]);
    return saved;
  },
};
export const savedProductText = (p: StockLine): string => `Saved ${quoted(p.product)}, counted in ${quoted(p.unit)}. Stock ${num(p.stock)}, reorder level ${num(p.reorderLevel)}.${DATA_NOTICE}`;

// --- set_reorder_level -----------------------------------------------------------

export const reorderLevelInput = z.object({
  product: productName,
  dailySales: level.describe("How many are sold on a usual day."),
  deliveryDays: z.number().int().min(0).max(60).describe("How many days the supplier takes."),
  safetyStock: level.describe("How many to keep extra, for a late supplier or a busy day."),
  confirmationToken,
});
type ReorderLevel = z.infer<typeof reorderLevelInput>;
export const reorderLevelOutput = z.object({ product: z.string(), unit: z.string(), reorderLevel: z.number(), calculation: z.string() });

/** (daily sales × delivery days) + safety stock: NOTES.md, decision 4. */
const calculate = (i: ReorderLevel) => Math.round((i.dailySales * i.deliveryDays + i.safetyStock) * 1000) / 1000;
const calculation = (i: ReorderLevel) => `${num(i.dailySales)} × ${i.deliveryDays} + ${num(i.safetyStock)} = ${num(calculate(i))}`;

export const setReorderLevel: Change<ReorderLevel, z.infer<typeof reorderLevelOutput>> = {
  async question(db, tenant, input) {
    requireAdmin(tenant, "set_reorder_level");
    const [p] = await findProducts(db, tenant.orgId, [input.product]);
    return { summary: `Change the reorder level of ${quoted(p.product)} from ${num(p.reorderLevel)} to ${num(calculate(input))} (${calculation(input)}).`, type: "save" };
  },
  async apply(db, tenant, input) {
    const [p] = await findProducts(db, tenant.orgId, [input.product]);
    await db.query("UPDATE products SET reorder_level = $3, delivery_days = $4, safety_stock = $5 WHERE org_id = $1 AND product_id = $2", [tenant.orgId, p.id, calculate(input), input.deliveryDays, input.safetyStock]);
    return { product: p.product, unit: p.unit, reorderLevel: calculate(input), calculation: calculation(input) };
  },
};
export const reorderLevelText = (r: z.infer<typeof reorderLevelOutput>): string => `${quoted(r.product)} is now low at ${num(r.reorderLevel)} or fewer (${r.calculation}).${DATA_NOTICE}`;
