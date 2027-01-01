// What holds for a whole shop: today only the spare days in every suggested
// order (NOTES.md, decision 19). A product's own settings are in catalog.ts.
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { confirmationToken } from "../security/question";
import { DATA_NOTICE, quoted } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { requireAdmin } from "./errors";
import { dayCount, nameReader } from "./stock-store";
import { type Change } from "./stock-write";

/** For a shop that hasn't chosen its own number yet. */
export const DEFAULT_BUFFER_DAYS = 3;
/** The newest changes that the answer shows. */
const CHANGES = 20;

/** The spare days of this shop. */
export async function readBufferDays(db: Db, orgId: string): Promise<number> {
  const [newest] = await db.query<{ days: number }>("SELECT buffer_days AS days FROM buffer_changes WHERE org_id = $1 ORDER BY change_id DESC LIMIT 1", [orgId]);
  return newest?.days ?? DEFAULT_BUFFER_DAYS;
}

export const shopSettingsInput = z.object({});
export const shopSettingsOutput = z.object({
  bufferDays: z.number().int().describe("Spare days of stock in every suggested order, on top of the delivery time."),
  isDefault: z.boolean().describe("The shop hasn't chosen its own number yet."),
  changes: z.array(z.object({ at: z.string().describe("Time in Pakistan."), by: z.string(), bufferDays: z.number().int() })).describe("The newest first."),
});
type ShopSettings = z.infer<typeof shopSettingsOutput>;

/** Anyone in the company may look. */
export async function getShopSettings(tenant: TenantContext): Promise<ShopSettings> {
  const rows = await forTenant(tenant, (db) =>
    db.query<ShopSettings["changes"][number]>(
      `SELECT to_char(changed_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS at, changed_by AS "by", buffer_days AS "bufferDays"
       FROM buffer_changes WHERE org_id = $1 ORDER BY change_id DESC LIMIT ${CHANGES}`, [tenant.orgId]));
  const name = await nameReader(tenant);
  return { bufferDays: rows[0]?.bufferDays ?? DEFAULT_BUFFER_DAYS, isDefault: rows.length === 0, changes: rows.map((r) => ({ ...r, by: name(r.by) })) };
}
export const shopSettingsText = (s: ShopSettings): string =>
  `A suggested order covers the delivery time and ${dayCount(s.bufferDays)} spare${s.isDefault ? " (the default: nobody changed it yet)" : ""}.${s.changes.map((c) => `\n- ${c.at}, ${quoted(c.by)}: set to ${dayCount(c.bufferDays)}`).join("")}${DATA_NOTICE}`;

export const bufferDaysInput = z.object({
  bufferDays: z.number().int().min(0).max(30).describe("Spare days of stock, e.g. 3. 0: none."),
  confirmationToken,
});
export const bufferDaysOutput = z.object({ bufferDays: z.number().int() });

export const setBufferDays: Change<z.infer<typeof bufferDaysInput>, z.infer<typeof bufferDaysOutput>> = {
  async question(db, tenant, { bufferDays }) {
    requireAdmin(tenant, "set_buffer_days");
    return { summary: `Change the spare days in every suggested order, for the whole shop, from ${await readBufferDays(db, tenant.orgId)} to ${bufferDays}.`, type: "save" };
  },
  async apply(db, tenant, { bufferDays }) {
    await db.query("INSERT INTO buffer_changes (org_id, buffer_days, changed_by) VALUES ($1, $2, $3)", [tenant.orgId, bufferDays, tenant.userId]);
    return { bufferDays };
  },
};
export const bufferDaysText = ({ bufferDays }: z.infer<typeof bufferDaysOutput>): string => `Every suggested order now covers the delivery time and ${dayCount(bufferDays)} spare.`;
