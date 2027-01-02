// The catalog: suppliers, products and their reorder levels. Managers change it.
import { z } from "zod";
import { forTenant } from "../db";
import { confirmationToken } from "../security/question";
import { DATA_NOTICE, isVisibleLine, quoted } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, ToolInputError } from "./errors";
import { readDailySales } from "./reorder-form";
import type { SupplierList } from "./purchase-orders-output";
import type { StockLine } from "./stock-output";
import { dayCount, findProducts, findSupplier, level, nameReader, num, productName, supplierName, today, unitName } from "./stock-store";
import { type Change } from "./stock-write";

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
  name: z.string().trim().min(1).max(100).refine(isVisibleLine, "Use one line of ordinary text.").describe("The supplier's name. If it exists already, its phone number is changed."),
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
    if (!old) {
      // A new name on its own loses nothing. A quantity may have been misheard.
      return input.openingStock ? { summary: `Add product ${quoted(input.name)}, with ${num(input.openingStock)} ${quoted(input.unit)} on the shelf now.`, type: "save" } : null;
    }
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
  reorderLevel: level.describe("The product counts as low at this many or fewer, e.g. 45."),
  deliveryDays: z.number().int().min(0).max(60).describe("How many days this product's supplier takes, e.g. 2, or 7 for once a week."),
  confirmationToken,
});
export const reorderLevelOutput = z.object({ product: z.string(), unit: z.string(), reorderLevel: z.number(), deliveryDays: z.number().int() });
type ReorderLevel = z.infer<typeof reorderLevelOutput>;

export const setReorderLevel: Change<z.infer<typeof reorderLevelInput>, ReorderLevel> = {
  async question(db, tenant, { product, reorderLevel, deliveryDays }) {
    requireAdmin(tenant, "set_reorder_level");
    const [p] = await findProducts(db, tenant.orgId, [product]);
    const [old] = await db.query<{ deliveryDays: number | null }>('SELECT delivery_days AS "deliveryDays" FROM products WHERE org_id = $1 AND product_id = $2', [tenant.orgId, p.id]);
    // The manager decides, but should know when the alert would come too late.
    const sold = ((await readDailySales(db, tenant.orgId, [p.id])).get(p.id) ?? 0) * deliveryDays;
    const late = sold > reorderLevel ? ` Careful: about ${num(sold)} are sold in ${dayCount(deliveryDays)}, so an alert at ${num(reorderLevel)} can come too late.` : "";
    return { summary: `Change ${quoted(p.product)}: reorder level from ${num(p.reorderLevel)} to ${num(reorderLevel)}, and delivery time from ${old.deliveryDays === null ? "not set" : dayCount(old.deliveryDays)} to ${dayCount(deliveryDays)}.${late}`, type: "save" };
  },
  async apply(db, tenant, { product, reorderLevel, deliveryDays }) {
    const [p] = await findProducts(db, tenant.orgId, [product]);
    await db.query("UPDATE products SET reorder_level = $3, delivery_days = $4 WHERE org_id = $1 AND product_id = $2", [tenant.orgId, p.id, reorderLevel, deliveryDays]);
    // The same transaction: no change without its record.
    await db.query("INSERT INTO reorder_changes (org_id, product_id, reorder_level, delivery_days, changed_by) VALUES ($1, $2, $3, $4, $5)", [tenant.orgId, p.id, reorderLevel, deliveryDays, tenant.userId]);
    return { product: p.product, unit: p.unit, reorderLevel, deliveryDays };
  },
};
export const reorderLevelText = (r: ReorderLevel): string => `${quoted(r.product)} is now low at ${num(r.reorderLevel)} or fewer, and its delivery takes ${dayCount(r.deliveryDays)}.${DATA_NOTICE}`;

// --- get_reorder_settings --------------------------------------------------------

/** The newest changes that one answer shows. */
const CHANGES = 20;
export const reorderSettingsInput = z.object({ product: productName });
const settings = { reorderLevel: z.number(), deliveryDays: z.number().int().nullable() };
export const reorderSettingsOutput = z.object({
  product: z.string(),
  unit: z.string(),
  ...settings,
  changes: z.array(z.object({ at: z.string().describe("Time in Pakistan."), by: z.string(), to: z.object(settings), from: z.object(settings).nullable().describe("null: the first change on record.") })).describe("The newest first."),
  more: z.boolean().describe("There are older changes that aren't shown."),
});
type ReorderSettings = z.infer<typeof reorderSettingsOutput>;
type Settings = Pick<ReorderSettings, "reorderLevel" | "deliveryDays">;

/** Anyone in the company may look. Only set_reorder_level changes something, and it is the manager's. */
export async function getReorderSettings(tenant: TenantContext, { product }: z.infer<typeof reorderSettingsInput>): Promise<ReorderSettings> {
  const { now, rows } = await forTenant(tenant, async (db) => {
    const [p] = await findProducts(db, tenant.orgId, [product]);
    const [now] = await db.query<Settings & { product: string; unit: string }>(
      'SELECT name AS product, unit, reorder_level::float8 AS "reorderLevel", delivery_days AS "deliveryDays" FROM products WHERE org_id = $1 AND product_id = $2', [tenant.orgId, p.id]);
    // One more than is shown, so the last one shown still knows what was before it.
    const rows = await db.query<Settings & { at: string; by: string }>(
      `SELECT to_char(changed_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS at, changed_by AS "by", reorder_level::float8 AS "reorderLevel", delivery_days AS "deliveryDays"
       FROM reorder_changes WHERE org_id = $1 AND product_id = $2 ORDER BY change_id DESC LIMIT $3`, [tenant.orgId, p.id, CHANGES + 1]);
    return { now, rows };
  });
  const name = await nameReader(tenant);
  const values = ({ reorderLevel, deliveryDays }: Settings): Settings => ({ reorderLevel, deliveryDays });
  return {
    ...now,
    changes: rows.slice(0, CHANGES).map((r, i) => ({ at: r.at, by: name(r.by), to: values(r), from: rows[i + 1] ? values(rows[i + 1]) : null })),
    more: rows.length > CHANGES,
  };
}

const settingsWords = (s: Settings): string =>
  `reorder level ${num(s.reorderLevel)}, delivery ${s.deliveryDays === null ? "time not set" : dayCount(s.deliveryDays)}`;
export function reorderSettingsText(s: ReorderSettings): string {
  const changes = s.changes.map((c) => `\n- ${c.at}, ${quoted(c.by)}: ${settingsWords(c.to)}${c.from === null ? " (the first on record)" : ` (before: ${settingsWords(c.from)})`}`);
  return `${quoted(s.product)}, counted in ${quoted(s.unit)}: ${settingsWords(s)}. ${changes.length === 0 ? "No changes are on record." : `Changes, the newest first:${changes.join("")}${s.more ? "\n- and older ones" : ""}`}${DATA_NOTICE}`;
}
