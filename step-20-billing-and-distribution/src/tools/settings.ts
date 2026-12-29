// get_company_settings and update_company_settings: each company's own rules,
// so a difference between customers is a row of data and never a branch in code.
//
// The row lives in the company's database (Neon, row-level security). KV holds
// a copy under org:<orgId>:settings, because settings are read often and
// change rarely. KV has no row-level security, so two things keep companies
// apart there: the key starts with the company (tenantKey), and the copy names
// its company, which is checked on every read.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../db";
import { confirmationToken, type Question } from "../security/question";
import type { TenantContext } from "../tenant/context";
import { tenantKey } from "../tenant/names";
import { requireAdmin } from "./errors";
import { readPlaybook, target } from "./playbook";

const currency = z.string().regex(/^[A-Z]{3}$/, "Use a three-letter ISO 4217 code in capitals, e.g. USD.");
const month = z.number().int().min(1).max(12);
const threshold = z.number().min(0).max(1_000_000_000).multipleOf(0.01);

export const settingsOutput = z.object({
  currency,
  fiscalYearStartMonth: month,
  salesThreshold: threshold,
});
export type CompanySettings = z.infer<typeof settingsOutput>;

// What get_company_settings shows: the settings, and the sales target from the
// playbook. Without it a client can't tell "no month reached the target" from
// "there is no target" (step 17's evals, prompt 21).
export const shownSettingsOutput = settingsOutput.extend({
  monthlySalesTarget: target.nullable().describe("Revenue to reach each month. null means that the company has set no target."),
});
export type ShownSettings = z.infer<typeof shownSettingsOutput>;

export const updateSettingsInput = z
  .object({
    currency: currency.optional().describe("Three-letter ISO 4217 currency code, e.g. USD or PKR."),
    fiscalYearStartMonth: month.optional().describe("Month the financial year starts, 1 (January) to 12."),
    salesThreshold: threshold.optional().describe("Order total, in the company's currency, from which a sale counts as large. 0 or more."),
    confirmationToken,
  })
  .refine(({ confirmationToken: _, ...settings }) => Object.values(settings).some((value) => value !== undefined), {
    message: "Give at least one setting to change.",
  });

const DEFAULTS: CompanySettings = { currency: "USD", fiscalYearStartMonth: 1, salesThreshold: 1000 };

// A safety net, not the main mechanism: an update deletes the copy at once.
// But KV is eventually consistent, so another location can serve the old copy
// for up to about a minute, and a read racing an update can store the old
// value again. The expiry bounds how long that can last.
const CACHE_SECONDS = 300;
const cachedSettings = z.object({ org: z.string(), settings: settingsOutput });

const settingsCache = () => (env as unknown as { SETTINGS_CACHE: KVNamespace }).SETTINGS_CACHE;
const cacheKey = (tenant: TenantContext) => tenantKey(tenant, "settings");

/** KV is only a cache: if it fails, log it and carry on with the database. */
async function tryCache<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    console.error(JSON.stringify({ event: "settings_cache_error", error: error instanceof Error ? error.name : "unknown" }));
    return null;
  }
}

const SELECT_SETTINGS = `
  SELECT currency, fiscal_year_start_month AS "fiscalYearStartMonth", sales_threshold::float8 AS "salesThreshold"
  FROM company_settings WHERE org_id = $1`;

export async function getSettings(tenant: TenantContext): Promise<CompanySettings> {
  const cached = cachedSettings.safeParse(await tryCache(() => settingsCache().get(cacheKey(tenant), "json")));
  if (cached.success && cached.data.org === tenant.orgId) return cached.data.settings;

  const [row] = await forTenant(tenant, (db) => db.query<CompanySettings>(SELECT_SETTINGS, [tenant.orgId]));
  const settings = row ?? DEFAULTS;
  await tryCache(() =>
    settingsCache().put(cacheKey(tenant), JSON.stringify({ org: tenant.orgId, settings }), { expirationTtl: CACHE_SECONDS }),
  );
  return settings;
}

/** The target is read from the database every time, like the rest of the playbook. */
export async function getShownSettings(tenant: TenantContext): Promise<ShownSettings> {
  const [settings, playbook] = await Promise.all([getSettings(tenant), forTenant(tenant, (db) => readPlaybook(db, tenant.orgId))]);
  return { ...settings, monthlySalesTarget: playbook?.monthlySalesTarget ?? null };
}

export async function updateSettingsQuestion(tenant: TenantContext, input: z.infer<typeof updateSettingsInput>): Promise<Question> {
  requireAdmin(tenant, "update_company_settings");
  // The row itself, not its cached copy: the user agrees to replace what is there now.
  const now = (await forTenant(tenant, (db) => db.query<CompanySettings>(SELECT_SETTINGS, [tenant.orgId])))[0] ?? DEFAULTS;
  const names = { currency: "currency", fiscalYearStartMonth: "first month of the financial year", salesThreshold: "large-sale threshold" } as const;
  const changes = (Object.keys(names) as (keyof typeof names)[]).filter((key) => input[key] !== undefined).map((key) => `${names[key]} from ${now[key]} to ${input[key]}`);
  const note = input.currency && input.currency !== now.currency ? " Amounts are relabelled, not converted." : "";
  return { summary: `Change your company's settings for everyone in it: ${changes.join("; ")}.${note}`, type: "update" };
}

// One statement, so two admins changing different settings at once don't undo
// each other: a setting that wasn't given ($2..$4 null) keeps its current value.
const UPSERT_SETTINGS = `
  INSERT INTO company_settings AS s (org_id, currency, fiscal_year_start_month, sales_threshold)
  VALUES ($1, coalesce($2::text, $5::text), coalesce($3::int, $6::int), coalesce($4::numeric, $7::numeric))
  ON CONFLICT (org_id) DO UPDATE SET
    currency                = coalesce($2::text, s.currency),
    fiscal_year_start_month = coalesce($3::int, s.fiscal_year_start_month),
    sales_threshold         = coalesce($4::numeric, s.sales_threshold),
    updated_at              = now()
  RETURNING currency, fiscal_year_start_month AS "fiscalYearStartMonth", sales_threshold::float8 AS "salesThreshold"`;

export async function updateSettings(tenant: TenantContext, input: z.infer<typeof updateSettingsInput>): Promise<CompanySettings> {
  requireAdmin(tenant, "update_company_settings");
  const [saved] = await forTenant(
    tenant,
    (db) =>
      db.query<CompanySettings>(UPSERT_SETTINGS, [
        tenant.orgId,
        input.currency ?? null,
        input.fiscalYearStartMonth ?? null,
        input.salesThreshold ?? null,
        DEFAULTS.currency,
        DEFAULTS.fiscalYearStartMonth,
        DEFAULTS.salesThreshold,
      ]),
    { write: true },
  );
  // After the commit, so a reader can't cache the old row again in between.
  await tryCache(() => settingsCache().delete(cacheKey(tenant)));
  return saved;
}

export function settingsText(s: CompanySettings): string {
  return `Currency ${s.currency}; financial year starts in month ${s.fiscalYearStartMonth}; large-sale threshold ${s.salesThreshold.toFixed(2)} ${s.currency}.`;
}

export function shownSettingsText(s: ShownSettings): string {
  const goal = s.monthlySalesTarget === null ? "No monthly sales target is set." : `Monthly sales target ${s.monthlySalesTarget.toFixed(2)} ${s.currency}.`;
  return `${settingsText(s)} ${goal}`;
}
