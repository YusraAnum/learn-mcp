// A company's playbook: its sales target, product terms and sign-off steps.
// An admin saves it with update_company_playbook, and the company-playbook
// skill (src/skills/company-playbook.ts) shows it to that company's users.
//
// It is read from Neon every time and never cached: the skill's digest is made
// from it, so an old copy could show a client a version that no longer exists.
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { confirmationToken, type Question } from "../security/question";
import { quoted, VISIBLE_LINE } from "../security/text";
import type { TenantContext } from "../tenant/context";
import { requireAdmin } from "./errors";

// One line of ordinary, visible text: hidden characters could carry something past
// the person who approves the skill.
// A refine, not a regex: a regex is published in the tool's JSON Schema, and
// clients that aren't written in JavaScript can't read \p{...} or \u{...} there.
const line = (max: number) =>
  z.string().trim().min(1).max(max).refine((text) => VISIBLE_LINE.test(text), "Use one line of plain text, with no line breaks or hidden characters.");

export const target = z.number().positive().max(1_000_000_000).multipleOf(0.01);
const productTerms = z.array(z.object({ product: line(100), terms: line(200) })).max(20);
const signOffSteps = z.array(line(200)).max(10);

export const playbookOutput = z.object({
  currency: z.string(),
  monthlySalesTarget: target.nullable(),
  productTerms,
  signOffSteps,
});
export type Playbook = z.infer<typeof playbookOutput>;

export const updatePlaybookInput = z
  .object({
    monthlySalesTarget: target.nullable().optional().describe("Revenue to reach each month, in the company's currency. The month that passes it sends the sales.threshold_reached event. null removes the target."),
    productTerms: productTerms
      .optional()
      .describe("The whole new list of terms, up to 20: a product or product group, and its terms in one line, e.g. 'Syrups' and 'Minimum 6 bottles per order'. An empty list removes them all."),
    signOffSteps: signOffSteps
      .optional()
      .describe("The whole new list of approval steps in order, up to 10, one line each, e.g. 'Discounts above 10%: sales manager approves'. An empty list removes them all."),
    confirmationToken,
  })
  .refine(({ confirmationToken: _, ...parts }) => Object.values(parts).some((value) => value !== undefined), { message: "Give at least one part of the playbook to change." });

// The currency comes from the settings row itself, not from its cached copy.
const SELECT_PLAYBOOK = `
  SELECT coalesce((SELECT s.currency FROM company_settings s WHERE s.org_id = $1), 'USD') AS currency,
         p.monthly_sales_target::float8 AS "monthlySalesTarget",
         p.product_terms AS "productTerms", p.sign_off_steps AS "signOffSteps"
  FROM company_playbooks p WHERE p.org_id = $1`;

/** The company's playbook, or null if its admins haven't written one (or emptied it). */
export async function readPlaybook(db: Db, orgId: string): Promise<Playbook | null> {
  const [row] = await db.query<Playbook>(SELECT_PLAYBOOK, [orgId]);
  if (!row) return null;
  const empty = row.monthlySalesTarget === null && row.productTerms.length === 0 && row.signOffSteps.length === 0;
  return empty ? null : row;
}

/** The new text in full, beside how much it replaces: people approve words, not a count of them. */
export async function updatePlaybookQuestion(tenant: TenantContext, input: z.infer<typeof updatePlaybookInput>): Promise<Question> {
  requireAdmin(tenant, "update_company_playbook");
  const now = await forTenant(tenant, (db) => readPlaybook(db, tenant.orgId));
  const list = (items: string[]) => (items.length ? `\n${items.map((item) => `  - ${item}`).join("\n")}` : " none");
  const parts: string[] = [];
  if (input.monthlySalesTarget !== undefined) parts.push(`- Monthly sales target: ${input.monthlySalesTarget ?? "none"} (now ${now?.monthlySalesTarget ?? "none"})`);
  if (input.productTerms) parts.push(`- Product terms, replacing the ${now?.productTerms.length ?? 0} there now:${list(input.productTerms.map((t) => `${quoted(t.product)}: ${quoted(t.terms)}`))}`);
  if (input.signOffSteps) parts.push(`- Sign-off steps, replacing the ${now?.signOffSteps.length ?? 0} there now:${list(input.signOffSteps.map((s) => quoted(s)))}`);
  return { summary: `Change the sales playbook that everyone in your company gets:\n${parts.join("\n")}`, type: "update" };
}

// One statement, so two admins changing different parts at once don't undo each
// other. $5 says whether a target was given, because null means "remove it".
const UPSERT_PLAYBOOK = `
  INSERT INTO company_playbooks AS p (org_id, monthly_sales_target, product_terms, sign_off_steps)
  VALUES ($1, $2::numeric, coalesce($3::jsonb, '[]'), coalesce($4::jsonb, '[]'))
  ON CONFLICT (org_id) DO UPDATE SET
    monthly_sales_target = CASE WHEN $5::boolean THEN $2::numeric ELSE p.monthly_sales_target END,
    product_terms        = coalesce($3::jsonb, p.product_terms),
    sign_off_steps       = coalesce($4::jsonb, p.sign_off_steps),
    updated_at           = now()`;

export async function updatePlaybook(tenant: TenantContext, input: z.infer<typeof updatePlaybookInput>): Promise<Playbook> {
  requireAdmin(tenant, "update_company_playbook");
  const json = (value: unknown) => (value === undefined ? null : JSON.stringify(value));
  return forTenant(
    tenant,
    async (db) => {
      await db.query(UPSERT_PLAYBOOK, [
        tenant.orgId,
        input.monthlySalesTarget ?? null,
        json(input.productTerms),
        json(input.signOffSteps),
        input.monthlySalesTarget !== undefined,
      ]);
      const [saved] = await db.query<Playbook>(SELECT_PLAYBOOK, [tenant.orgId]);
      return saved;
    },
    { write: true },
  );
}

export function playbookText(p: Playbook): string {
  const goal = p.monthlySalesTarget === null ? "no sales target" : `sales target ${p.monthlySalesTarget.toFixed(2)} ${p.currency} a month`;
  return `Playbook saved: ${goal}, ${p.productTerms.length} product terms, ${p.signOffSteps.length} sign-off steps. The company-playbook skill now has this version, so people may be asked to approve it again.`;
}
