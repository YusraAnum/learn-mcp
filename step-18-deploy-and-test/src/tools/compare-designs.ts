// compare_designs: asks one question of the flat spreadsheet
// (staging.flat_sales) and of the normalized tables, then reports where the
// answers differ and which anomalies the flat design lets in.
//
// - The flat side is Stockroom's sample sheet, the same for every company, so
//   it holds no company's private data.
// - The normalized side is the caller's own company ($1). It matches the
//   sheet once the sample data has been copied in (scripts/seed-my-company.ts).
// Both sides are fixed SQL; the only input is a question name from an enum.
import { z } from "zod";
import type { Db } from "../db";
import { DATA_NOTICE, quoted } from "../security/text";

// A row of the flat sheet whose product, price and quantity cells list several
// values. Its numbers can't be summed, so the flat side has to skip them, the
// way a spreadsheet formula would show an error or quietly ignore them.
const LIST_ROW = "unit_price LIKE '%,%'";
const FLAT_AMOUNT = `sum(CASE WHEN ${LIST_ROW} THEN NULL ELSE unit_price::numeric * quantity::int END)`;

// MATERIALIZED for the same reason as in business-questions.ts: work it out once.
const NORMALIZED_LINES = `
  WITH lines AS MATERIALIZED (
    SELECT o.order_date, o.customer_id, i.product_id, i.quantity * i.unit_price AS amount
    FROM orders o
    JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1
  )`;

interface Comparison {
  title: string;
  flat: string;
  normalized: string;
}

// Every query returns (label, value): the label is what the revenue is grouped by.
const COMPARISONS = {
  total_revenue: {
    title: "Total revenue",
    flat: `SELECT 'all sales' AS label, round(${FLAT_AMOUNT}, 2)::float8 AS value FROM staging.flat_sales`,
    normalized: `${NORMALIZED_LINES}
      SELECT 'all sales' AS label, round(sum(l.amount), 2)::float8 AS value FROM lines l`,
  },
  monthly_revenue: {
    title: "Revenue by month",
    flat: `SELECT to_char(order_date, 'YYYY-MM') AS label, round(${FLAT_AMOUNT}, 2)::float8 AS value
      FROM staging.flat_sales GROUP BY 1`,
    normalized: `${NORMALIZED_LINES}
      SELECT to_char(l.order_date, 'YYYY-MM') AS label, round(sum(l.amount), 2)::float8 AS value FROM lines l GROUP BY 1`,
  },
  top_products: {
    title: "Revenue by product",
    flat: `SELECT product_name AS label, round(${FLAT_AMOUNT}, 2)::float8 AS value
      FROM staging.flat_sales GROUP BY 1`,
    normalized: `${NORMALIZED_LINES}
      SELECT p.name AS label, round(sum(l.amount), 2)::float8 AS value
      FROM lines l JOIN products p ON p.org_id = $1 AND p.product_id = l.product_id
      GROUP BY 1`,
  },
  revenue_by_category: {
    title: "Revenue by category",
    flat: `SELECT product_category AS label, round(${FLAT_AMOUNT}, 2)::float8 AS value
      FROM staging.flat_sales GROUP BY 1`,
    normalized: `${NORMALIZED_LINES}
      SELECT c.name AS label, round(sum(l.amount), 2)::float8 AS value
      FROM lines l
      JOIN products p   ON p.org_id = $1 AND p.product_id = l.product_id
      JOIN categories c ON c.org_id = $1 AND c.category_id = p.category_id
      GROUP BY 1`,
  },
  top_customers: {
    title: "Revenue by customer",
    flat: `SELECT customer_name AS label, round(${FLAT_AMOUNT}, 2)::float8 AS value
      FROM staging.flat_sales GROUP BY 1`,
    normalized: `${NORMALIZED_LINES}
      SELECT cu.name AS label, round(sum(l.amount), 2)::float8 AS value
      FROM lines l JOIN customers cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
      GROUP BY 1`,
  },
} satisfies Record<string, Comparison>;

type ComparisonName = keyof typeof COMPARISONS;
const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

export const compareDesignsInput = z.object({
  question: z
    .enum(COMPARISON_NAMES)
    .describe("Which revenue question to ask of both designs: total_revenue, monthly_revenue, top_products, revenue_by_category or top_customers."),
});

const differenceSchema = z.object({
  label: z.string(),
  flat: z.number().nullable(),
  normalized: z.number().nullable(),
  difference: z.number().nullable().describe("normalized minus flat"),
  why: z.string(),
});

export const compareDesignsOutput = z.object({
  question: z.enum(COMPARISON_NAMES),
  title: z.string(),
  flatSource: z.string(),
  normalizedSource: z.string(),
  companyHasData: z.boolean(),
  matchingRows: z.number().int(),
  differences: z.array(differenceSchema),
  anomalies: z.object({
    listRows: z.number().int().describe("Sheet rows with several products in one cell (breaks 1NF)"),
    listRowExamples: z.array(z.object({ orderNumber: z.string(), products: z.string() })),
    customersWithConflictingDetails: z.array(z.object({ customer: z.string(), emails: z.array(z.string()), cities: z.array(z.string()) })),
    productsWithConflictingCategories: z.array(z.object({ product: z.string(), categories: z.array(z.string()) })),
    rowsRepeatingCustomerDetails: z.number().int(),
    distinctCustomersInSheet: z.number().int(),
    customersInYourCompany: z.number().int(),
  }),
});
export type CompareDesignsOutput = z.infer<typeof compareDesignsOutput>;

const ANOMALY_SQL = {
  listRows: `SELECT order_number, product_name FROM staging.flat_sales WHERE ${LIST_ROW} ORDER BY row_no`,
  customers: `
    SELECT customer_name AS customer,
           array_agg(DISTINCT customer_email) AS emails, array_agg(DISTINCT customer_city) AS cities
    FROM staging.flat_sales
    GROUP BY customer_name
    HAVING count(DISTINCT customer_email) > 1 OR count(DISTINCT customer_city) > 1
    ORDER BY customer_name`,
  products: `
    SELECT product_name AS product, array_agg(DISTINCT product_category) AS categories
    FROM staging.flat_sales WHERE NOT ${LIST_ROW}
    GROUP BY product_name HAVING count(DISTINCT product_category) > 1
    ORDER BY product_name`,
  repetition: `
    SELECT count(*)::int AS rows, count(DISTINCT customer_name)::int AS customers,
           (SELECT count(*)::int FROM customers WHERE org_id = $1) AS company_customers
    FROM staging.flat_sales`,
};

type Labelled = { label: string; value: number | null };

function explain(label: string, flat: number | null | undefined, normalized: number | null | undefined): string {
  if (label.includes(",")) {
    return "Only in the flat sheet: a cell that lists several values, so it isn't a real product, category or customer, and its revenue can't be added up.";
  }
  if (flat === undefined) return "Only in your company's tables: the flat sheet has no row with this label.";
  if (normalized === undefined) return "Only in the flat sheet: your company's tables have no sales for it.";
  if (flat === null) return "The flat sheet has this label only in cells it can't add up.";
  if (normalized !== null && normalized > flat) {
    return "The flat sheet undercounts: some of these sales sit in cells that list several products, which the sum has to skip.";
  }
  return "The two designs disagree; check whether your company's data still matches the sample sheet.";
}

export async function compareDesigns(
  db: Db,
  orgId: string,
  input: z.infer<typeof compareDesignsInput>,
): Promise<CompareDesignsOutput> {
  const c: Comparison = COMPARISONS[input.question];
  const flat = await db.query<Labelled>(c.flat);
  const normalized = await db.query<Labelled>(c.normalized, [orgId]);

  const flatBy = new Map(flat.map((r) => [r.label, r.value]));
  const normBy = new Map(normalized.map((r) => [r.label, r.value]));
  const labels = [...new Set([...flatBy.keys(), ...normBy.keys()])].sort();

  let matchingRows = 0;
  const differences: z.infer<typeof differenceSchema>[] = [];
  for (const label of labels) {
    const f = flatBy.get(label);
    const n = normBy.get(label);
    if (f !== undefined && n !== undefined && f === n) {
      matchingRows += 1;
      continue;
    }
    const difference = typeof f === "number" && typeof n === "number" ? Math.round((n - f) * 100) / 100 : null;
    differences.push({ label, flat: f ?? null, normalized: n ?? null, difference, why: explain(label, f, n) });
  }

  const listRows = await db.query<{ order_number: string; product_name: string }>(ANOMALY_SQL.listRows);
  const customers = await db.query<{ customer: string; emails: string[]; cities: string[] }>(ANOMALY_SQL.customers);
  const products = await db.query<{ product: string; categories: string[] }>(ANOMALY_SQL.products);
  const [repetition] = await db.query<{ rows: number; customers: number; company_customers: number }>(ANOMALY_SQL.repetition, [orgId]);

  return {
    question: input.question,
    title: c.title,
    flatSource: "staging.flat_sales: Stockroom's sample spreadsheet, the same for every company",
    normalizedSource: "customers, categories, products, orders and order_items for your company",
    companyHasData: normalized.length > 0 && normalized.some((r) => r.value !== null),
    matchingRows,
    differences,
    anomalies: {
      listRows: listRows.length,
      listRowExamples: listRows.slice(0, 5).map((r) => ({ orderNumber: r.order_number, products: r.product_name })),
      customersWithConflictingDetails: customers,
      productsWithConflictingCategories: products,
      rowsRepeatingCustomerDetails: repetition.rows,
      distinctCustomersInSheet: repetition.customers,
      customersInYourCompany: repetition.company_customers,
    },
  };
}

export function compareText(result: CompareDesignsOutput): string {
  const a = result.anomalies;
  const lines = [`${result.title}: flat sheet vs. your company's normalized tables.`];
  if (!result.companyHasData) {
    lines.push("Your company has no sales in the normalized tables yet, so only the flat side has numbers. An admin can copy the sample data in with the seed script.");
  }
  lines.push(`${result.matchingRows} rows match; ${result.differences.length} differ.`);
  for (const d of result.differences.slice(0, 10)) {
    lines.push(`- ${quoted(d.label)}: flat ${d.flat ?? "n/a"}, normalized ${d.normalized ?? "n/a"}. ${d.why}`);
  }
  if (result.differences.length > 10) lines.push(`- ...and ${result.differences.length - 10} more in the structured result.`);
  lines.push(
    "",
    "Anomalies the flat design allows:",
    `- ${a.listRows} rows list several products in one cell (breaks 1NF), so their sales are skipped by every sum.`,
    `- Customer details are stored on ${a.rowsRepeatingCustomerDetails} rows for ${a.distinctCustomersInSheet} customers (update anomaly risk); the normalized design stores each customer once (${a.customersInYourCompany} in your company).`,
    `- Customers with conflicting emails or cities right now: ${a.customersWithConflictingDetails.length}. Products with conflicting categories: ${a.productsWithConflictingCategories.length}. The normalized tables can't hold such conflicts: each fact has one row.`,
  );
  return lines.join("\n") + DATA_NOTICE;
}
