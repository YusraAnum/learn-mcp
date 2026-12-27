// The draft order tools: build one order over several messages, look at it,
// then submit it. The draft is in the user's own Durable Object
// (src/state/user-state.ts); Neon only sees the finished order.
//
// Names are checked against the catalog when they are added, so a mistake
// shows up at once, and again by create_order's own logic on submit, because
// the catalog can change in between. Prices are never stored in the draft.
import { z } from "zod";
import { forTenant, type Db } from "../db";
import { writeWithEvents } from "../events/emit";
import { confirmationToken, type Question } from "../security/question";
import { DATA_NOTICE, quoted } from "../security/text";
import { userState } from "../state";
import { DRAFT_LIFETIME_MS, MAX_LINES, MAX_QUANTITY, type Draft } from "../state/user-state";
import type { TenantContext } from "../tenant/context";
import type { TenantEnvelope } from "../tenant/names";
import { createOrder, createOrderInput, createOrderText, LOCK_NUMBERS, orderQuestion, type CreateOrderInput, type CreateOrderOutput } from "./create-order";
import { createOrderOutput } from "./create-order-output";
import { ToolInputError } from "./errors";

// --- What the draft tools return ---------------------------------------------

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

const CUSTOMER = "SELECT name FROM customers WHERE org_id = $1 AND email = $2";
const PRODUCTS = `
  SELECT name, list_price::float8 AS price FROM products
  WHERE org_id = $1 AND lower(name) = ANY($2::text[])`;

const cents = (n: number) => Math.round(n * 100) / 100;

/** The draft with today's names and prices, and what it still needs. */
export async function describeDraft(db: Db, orgId: string, draft: Draft): Promise<DraftOutput> {
  const [customer] = draft.customerEmail ? await db.query<{ name: string }>(CUSTOMER, [orgId, draft.customerEmail]) : [];
  const products = draft.lines.length
    ? await db.query<{ name: string; price: number }>(PRODUCTS, [orgId, draft.lines.map((l) => l.product.toLowerCase())])
    : [];
  const prices = new Map(products.map((p) => [p.name.toLowerCase(), p.price]));
  const lines = draft.lines.map(({ product, quantity }) => {
    const unitPrice = prices.get(product.toLowerCase()) ?? null;
    return { product, quantity, unitPrice, amount: unitPrice === null ? null : cents(unitPrice * quantity) };
  });

  const missing: string[] = [];
  if (!draft.customerEmail) missing.push("the customer's email");
  else if (!customer) missing.push(`a customer who still exists (${draft.customerEmail} doesn't)`);
  if (lines.length === 0) missing.push("at least one product");
  for (const line of lines) if (line.unitPrice === null) missing.push(`a replacement for "${line.product}", which is no longer in the catalog`);
  return {
    empty: false,
    customer: draft.customerEmail ? { name: customer?.name ?? null, email: draft.customerEmail } : null,
    orderDate: draft.orderDate,
    lines,
    estimatedTotal: cents(lines.reduce((sum, l) => sum + (l.amount ?? 0), 0)),
    missing,
    expiresAt: new Date(draft.updatedAt + DRAFT_LIFETIME_MS).toISOString(),
  };
}

const EMPTY: DraftOutput = { empty: true, customer: null, orderDate: null, lines: [], estimatedTotal: 0, missing: ["the customer's email", "at least one product"], expiresAt: null };

export function draftText(d: DraftOutput): string {
  if (d.empty) return "There is no draft order. add_to_draft starts one.";
  const who = d.customer ? `${d.customer.name === null ? "Unknown customer" : quoted(d.customer.name)} <${d.customer.email}>` : "no customer yet";
  const lines = d.lines.map((l) => `- ${l.quantity} × ${quoted(l.product)}${l.amount === null ? "" : ` at ${l.unitPrice!.toFixed(2)} = ${l.amount.toFixed(2)}`}`);
  const next = d.missing.length ? `Still needed: ${d.missing.join("; ")}.` : "Ready: show it to the user, and call submit_draft when they agree.";
  return `Draft order for ${who}, dated ${d.orderDate ?? "the day it is submitted"} (not saved as an order yet):\n${lines.join("\n")}\nEstimated total ${d.estimatedTotal.toFixed(2)} at today's prices. ${next}${DATA_NOTICE}`;
}

// --- add_to_draft --------------------------------------------------------------

export const addToDraftInput = z
  .object({
    customerEmail: createOrderInput.shape.customerEmail.optional().describe("Email of an existing customer. Replaces the one in the draft."),
    orderDate: createOrderInput.shape.orderDate.describe("Order date, YYYY-MM-DD, not in the future. Leave out for the day the draft is submitted."),
    lines: z
      .array(
        z.object({
          product: z.string().trim().min(1).max(100).describe("The product's exact name in your catalog, e.g. 'Arabica Coffee Beans 1kg'."),
          quantity: z.number().int().min(0).max(MAX_QUANTITY).describe("Units, 1 to 1000. 0 only with mode 'set', to take the product out."),
        }),
      )
      .max(MAX_LINES)
      .default([])
      .describe("Products to add or change, each on one line."),
    mode: z
      .enum(["add", "set"])
      .default("add")
      .describe("'add' (default) adds these quantities to what the draft has. 'set' makes them the new quantities: use it to correct a line."),
  })
  .refine((input) => input.customerEmail || input.orderDate || input.lines.length > 0, { message: "Give a customer, a date or at least one line." })
  .refine((input) => new Set(input.lines.map((l) => l.product.toLowerCase())).size === input.lines.length, { message: "Each product may appear on only one line.", path: ["lines"] })
  .refine((input) => input.mode === "set" || input.lines.every((l) => l.quantity > 0), { message: "A quantity of 0 needs mode 'set'.", path: ["lines"] })
  .refine((input) => !input.orderDate || input.orderDate <= new Date().toISOString().slice(0, 10), { message: "orderDate can't be in the future.", path: ["orderDate"] });

export async function addToDraft(tenant: TenantContext, input: z.infer<typeof addToDraftInput>): Promise<DraftOutput> {
  const customerEmail = input.customerEmail?.toLowerCase();
  // Taking a product out must work even when the catalog no longer has it.
  const wanted = input.lines.filter((l) => l.quantity > 0);
  const current = await userState(tenant).getDraft();
  const catalogNames = await forTenant(tenant, async (db) => {
    const found = customerEmail ? await db.query(CUSTOMER, [tenant.orgId, customerEmail]) : [];
    const products = await db.query<{ name: string }>(PRODUCTS, [tenant.orgId, wanted.map((l) => l.product.toLowerCase())]);
    const names = new Map(products.map((p) => [p.name.toLowerCase(), p.name]));
    const unknown = wanted.filter((l) => !names.has(l.product.toLowerCase())).map((l) => `"${l.product}"`);
    const problems = [
      ...(customerEmail && found.length === 0 ? [`No customer with the email ${customerEmail} in your company.`] : []),
      ...(unknown.length ? [`No product named ${unknown.join(", ")} in your company's catalog.`] : []),
    ];
    if (problems.length) {
      throw new ToolInputError(`${problems.join(" ")} The draft wasn't changed. Check the spelling: list_orders shows customer emails, and find_products finds a product by what it is for or part of its name.`);
    }
    return names;
  });

  // The catalog's own spelling, so "syrup" and "Syrup" are one line.
  const inDraft = new Map((current?.lines ?? []).map((l) => [l.product.toLowerCase(), l.product]));
  const lines = input.lines.map(({ product, quantity }) => ({ product: catalogNames.get(product.toLowerCase()) ?? inDraft.get(product.toLowerCase()) ?? product, quantity }));
  const changed = await userState(tenant).changeDraft({ customerEmail, orderDate: input.orderDate, lines, mode: input.mode });
  if (!changed.ok) throw new ToolInputError(`${changed.problem} The draft wasn't changed.`);
  return show(tenant, changed.draft);
}

// --- view_draft and clear_draft --------------------------------------------------

export async function viewDraft(tenant: TenantContext): Promise<DraftOutput> {
  const draft = await userState(tenant).getDraft();
  return draft ? show(tenant, draft) : EMPTY;
}

const show = (tenant: TenantContext, draft: Draft) => forTenant(tenant, (db) => describeDraft(db, tenant.orgId, draft));

/** Input of clear_draft and submit_draft. */
export const confirmOnlyInput = z.object({ confirmationToken });

/** null: there is no draft, so nothing can be lost. */
export async function clearDraftQuestion(tenant: TenantContext): Promise<Question | null> {
  const draft = await userState(tenant).getDraft();
  if (!draft) return null;
  const lines = draft.lines.map((l) => `${l.quantity} × ${quoted(l.product)}`).join(", ") || "no products yet";
  return { summary: `Throw away your draft order for ${draft.customerEmail ?? "no customer yet"}: ${lines}. It can't be brought back. Saved orders aren't touched.`, type: "clear" };
}

export const clearDraftOutput = z.object({ cleared: z.boolean() });

export async function clearDraft(tenant: TenantContext): Promise<z.infer<typeof clearDraftOutput>> {
  return { cleared: await userState(tenant).clearDraft() };
}

export function clearDraftText({ cleared }: z.infer<typeof clearDraftOutput>): string {
  return cleared ? "The draft order is cleared. No saved order was touched." : "There was no draft order to clear.";
}

// --- submit_draft ----------------------------------------------------------------

export const submitDraftOutput = createOrderOutput.extend({ draftCleared: z.boolean() });
export type SubmitDraftOutput = z.infer<typeof submitDraftOutput>;

const ORDER_FROM_DRAFT = `
  SELECT o.order_number AS "orderNumber", to_char(o.order_date, 'YYYY-MM-DD') AS "orderDate", c.name AS customer,
         p.name AS product, i.quantity, i.unit_price::float8 AS "unitPrice"
  FROM orders o
  JOIN customers c   ON c.org_id = $1 AND c.customer_id = o.customer_id
  JOIN order_items i ON i.org_id = $1 AND i.order_id = o.order_id
  JOIN products p    ON p.org_id = $1 AND p.product_id = i.product_id
  WHERE o.org_id = $1 AND o.draft_id = $2
  ORDER BY i.product_id`;

/**
 * Saves the draft's order, or returns the one already saved from it. Runs in
 * one write transaction. The lock makes a second submit at the same moment
 * wait here, and then find the first one's order.
 */
export async function orderFromDraft(db: Db, by: TenantEnvelope, draft: Draft): Promise<CreateOrderOutput> {
  const { orgId } = by;
  await db.query(LOCK_NUMBERS, [orgId]);
  const rows = await db.query<{ orderNumber: string; orderDate: string; customer: string; product: string; quantity: number; unitPrice: number }>(ORDER_FROM_DRAFT, [orgId, draft.id]);
  if (rows.length > 0) {
    const lines = rows.map((r) => ({ product: r.product, quantity: r.quantity, unitPrice: r.unitPrice, amount: cents(r.quantity * r.unitPrice) }));
    const { orderNumber, orderDate, customer } = rows[0];
    return { orderNumber, orderDate, customer, lines, total: cents(lines.reduce((sum, l) => sum + l.amount, 0)) };
  }
  return createOrder(db, by, orderIn(draft), draft.id);
}

/** The draft as an order's input, or an error that says what it still needs. */
function orderIn(draft: Draft): CreateOrderInput {
  const order = createOrderInput.safeParse({ customerEmail: draft.customerEmail ?? undefined, orderDate: draft.orderDate ?? undefined, lines: draft.lines });
  if (!order.success) {
    const needs = [...(draft.customerEmail ? [] : ["the customer's email"]), ...(draft.lines.length ? [] : ["at least one product"])];
    throw new ToolInputError(`The draft isn't finished${needs.length ? `: it still needs ${needs.join(" and ")}` : ""}. Nothing was saved, and the draft is unchanged. Use add_to_draft, then submit again.`);
  }
  return order.data;
}

/** Built from the draft as it is now, so a yes to an older version of it no longer fits. */
export async function submitDraftQuestion(tenant: TenantContext): Promise<Question> {
  const draft = await openDraft(tenant);
  return forTenant(tenant, (db) => orderQuestion(db, tenant.orgId, orderIn(draft)));
}

async function openDraft(tenant: TenantContext): Promise<Draft> {
  const draft = await userState(tenant).getDraft();
  if (!draft) throw new ToolInputError("There is no draft order to submit. If you submitted one just now, list_orders shows it. Otherwise start with add_to_draft.");
  return draft;
}

export async function submitDraft(tenant: TenantContext): Promise<SubmitDraftOutput> {
  const draft = await openDraft(tenant);
  const order = await writeWithEvents(tenant, (db) => orderFromDraft(db, tenant, draft));
  // Only now, with the order committed. The order stands even if this fails.
  const draftCleared = await clearSubmitted(tenant, draft.id);
  return { ...order, draftCleared };
}

async function clearSubmitted(tenant: TenantContext, id: string): Promise<boolean> {
  try {
    const state = userState(tenant);
    return (await state.clearDraft(id)) || (await state.getDraft()) === null; // or a submit at the same moment cleared it
  } catch {
    return false;
  }
}

export function submitDraftText(result: SubmitDraftOutput): string {
  const saved = createOrderText(result);
  return result.draftCleared
    ? `${saved}\nThe draft is cleared.`
    : `${saved}\nThe draft was not cleared, perhaps because it was changed while the order was being saved. The order above is saved. Look at view_draft with the user, and clear_draft unless they want a second order.`;
}
