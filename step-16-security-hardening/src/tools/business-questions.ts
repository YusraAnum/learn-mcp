// answer_business_question: ten named questions, each a fixed SQL query
// written and reviewed here. The model picks a name from an enum and may give
// a date range and a row limit; those arrive as parameters ($2, $3, $4),
// never as SQL. $1 is always the signed-in user's company.
import { z } from "zod";
import type { Db } from "../db";
import { DATA_NOTICE, quotedCell } from "../security/text";

// Every question starts from the company's order lines in the date range.
// Each join below repeats org_id, so no row of another company can join in.
// MATERIALIZED: work the lines out once. For a company that joined after Postgres
// last counted its rows, the planner expects almost none, and slow_movers then
// repeated this whole join for every product, past the 3 second limit.
export const LINES = `
  WITH lines AS MATERIALIZED (
    SELECT o.order_id, o.order_date, o.customer_id, i.product_id, i.quantity, i.unit_price,
           i.quantity * i.unit_price AS amount
    FROM orders o
    JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1
      AND o.order_date BETWEEN coalesce($2::date, '-infinity') AND coalesce($3::date, 'infinity')
  )`;

const PRODUCT_JOIN = `
  JOIN products p   ON p.org_id = $1 AND p.product_id = l.product_id
  JOIN categories c ON c.org_id = $1 AND c.category_id = p.category_id`;

interface Question {
  title: string;
  description: string;
  /** True when the query takes the row limit as $4. */
  limited: boolean;
  sql: string;
}

const QUESTIONS = {
  monthly_revenue: {
    title: "Monthly revenue",
    description: "Revenue and number of orders for each month.",
    limited: false,
    sql: `${LINES}
      SELECT to_char(order_date, 'YYYY-MM') AS month,
             count(DISTINCT order_id)::int AS orders,
             round(sum(amount), 2)::float8 AS revenue
      FROM lines GROUP BY 1 ORDER BY 1`,
  },
  top_products: {
    title: "Top products",
    description: "The products that brought in the most revenue, with units sold.",
    limited: true,
    sql: `${LINES}
      SELECT p.name AS product, c.name AS category,
             sum(l.quantity)::int AS units, round(sum(l.amount), 2)::float8 AS revenue
      FROM lines l ${PRODUCT_JOIN}
      GROUP BY p.product_id, p.name, c.name
      ORDER BY revenue DESC, product LIMIT $4`,
  },
  top_customers: {
    title: "Best customers",
    description: "The customers who spent the most, with their city and number of orders.",
    limited: true,
    sql: `${LINES}
      SELECT cu.name AS customer, cu.city,
             count(DISTINCT l.order_id)::int AS orders, round(sum(l.amount), 2)::float8 AS revenue
      FROM lines l
      JOIN customers cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
      GROUP BY cu.customer_id, cu.name, cu.city
      ORDER BY revenue DESC, customer LIMIT $4`,
  },
  revenue_by_category: {
    title: "Revenue by category",
    description: "Units, revenue and share of total revenue for each product category.",
    limited: false,
    sql: `${LINES}
      SELECT c.name AS category, sum(l.quantity)::int AS units,
             round(sum(l.amount), 2)::float8 AS revenue,
             round(100 * sum(l.amount) / sum(sum(l.amount)) OVER (), 1)::float8 AS share_percent
      FROM lines l ${PRODUCT_JOIN}
      GROUP BY c.category_id, c.name
      ORDER BY revenue DESC`,
  },
  revenue_by_city: {
    title: "Revenue by city",
    description: "Customers, orders and revenue for each customer city.",
    limited: false,
    sql: `${LINES}
      SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers,
             count(DISTINCT l.order_id)::int AS orders, round(sum(l.amount), 2)::float8 AS revenue
      FROM lines l
      JOIN customers cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
      GROUP BY cu.city
      ORDER BY revenue DESC`,
  },
  average_order_value: {
    title: "Average order value",
    description: "Number of orders, total revenue, average order value and average lines per order.",
    limited: false,
    sql: `${LINES}
      SELECT count(*)::int AS orders, round(sum(total), 2)::float8 AS revenue,
             round(avg(total), 2)::float8 AS average_order_value,
             round(avg(line_count), 2)::float8 AS average_lines_per_order
      FROM (SELECT order_id, sum(amount) AS total, count(*) AS line_count FROM lines GROUP BY order_id) AS per_order`,
  },
  price_changes: {
    title: "Price changes",
    description: "Products sold at more than one price, with today's list price and the lowest and highest prices paid.",
    limited: false,
    sql: `${LINES}
      SELECT p.name AS product, p.list_price::float8 AS list_price,
             min(l.unit_price)::float8 AS lowest_paid, max(l.unit_price)::float8 AS highest_paid,
             to_char(min(l.order_date) FILTER (WHERE l.unit_price = p.list_price), 'YYYY-MM-DD') AS list_price_since
      FROM lines l ${PRODUCT_JOIN}
      GROUP BY p.product_id, p.name, p.list_price
      HAVING min(l.unit_price) <> max(l.unit_price)
      ORDER BY product`,
  },
  inactive_customers: {
    title: "Inactive customers",
    description: "Customers with no order in the 60 days before the end of the range (or before the latest order, if no end is given).",
    limited: false,
    sql: `${LINES},
      ref AS (SELECT coalesce($3::date, (SELECT max(order_date) FROM orders WHERE org_id = $1)) AS day)
      SELECT cu.name AS customer, cu.city,
             to_char(max(l.order_date), 'YYYY-MM-DD') AS last_order,
             (SELECT day FROM ref) - max(l.order_date) AS days_since_last_order
      FROM customers cu
      LEFT JOIN lines l ON l.customer_id = cu.customer_id
      WHERE cu.org_id = $1
      GROUP BY cu.customer_id, cu.name, cu.city
      HAVING max(l.order_date) IS NULL OR (SELECT day FROM ref) - max(l.order_date) >= 60
      ORDER BY max(l.order_date) NULLS FIRST, customer`,
  },
  sales_by_weekday: {
    title: "Sales by weekday",
    description: "Orders and revenue for each day of the week, Monday first.",
    limited: false,
    sql: `${LINES}
      SELECT to_char(order_date, 'FMDay') AS weekday,
             count(DISTINCT order_id)::int AS orders, round(sum(amount), 2)::float8 AS revenue
      FROM lines
      GROUP BY extract(isodow FROM order_date), to_char(order_date, 'FMDay')
      ORDER BY extract(isodow FROM order_date)`,
  },
  slow_movers: {
    title: "Slow movers",
    description: "The products with the fewest units sold, including products that didn't sell at all.",
    limited: true,
    sql: `${LINES}
      SELECT p.name AS product, c.name AS category,
             coalesce(sum(l.quantity), 0)::int AS units,
             coalesce(round(sum(l.amount), 2), 0)::float8 AS revenue,
             to_char(max(l.order_date), 'YYYY-MM-DD') AS last_sold
      FROM products p
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      LEFT JOIN lines l ON l.product_id = p.product_id
      WHERE p.org_id = $1
      GROUP BY p.product_id, p.name, c.name
      ORDER BY units, product LIMIT $4`,
  },
} satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export const answerBusinessQuestionInput = z
  .object({
    question: z
      .enum(QUESTION_NAMES)
      .describe(
        "Which question to answer: " +
          QUESTION_NAMES.map((name) => `${name} (${QUESTIONS[name].description})`).join("; "),
      ),
    from: z.iso.date().optional().describe("First order date to include, YYYY-MM-DD. Leave out for no lower bound."),
    to: z.iso.date().optional().describe("Last order date to include, YYYY-MM-DD. Leave out for no upper bound."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(20)
      .default(5)
      .describe("How many rows for top_products, top_customers and slow_movers (1 to 20, default 5). Ignored by the others."),
  })
  .refine((input) => !input.from || !input.to || input.from <= input.to, {
    message: "from must be on or before to.",
    path: ["from"],
  });

const cell = z.union([z.string(), z.number(), z.null()]);

export const answerBusinessQuestionOutput = z.object({
  question: z.enum(QUESTION_NAMES),
  title: z.string(),
  description: z.string(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  columns: z.array(z.string()),
  rows: z.array(z.record(z.string(), cell)),
});
export type AnswerBusinessQuestionOutput = z.infer<typeof answerBusinessQuestionOutput>;

export async function answerBusinessQuestion(
  db: Db,
  orgId: string,
  input: z.infer<typeof answerBusinessQuestionInput>,
): Promise<AnswerBusinessQuestionOutput> {
  const q: Question = QUESTIONS[input.question];
  const params: unknown[] = [orgId, input.from ?? null, input.to ?? null];
  if (q.limited) params.push(input.limit);

  const rows = await db.query<Record<string, string | number | null>>(q.sql, params);
  return {
    question: input.question,
    title: q.title,
    description: q.description,
    from: input.from ?? null,
    to: input.to ?? null,
    columns: rows.length ? Object.keys(rows[0]) : [],
    rows,
  };
}

/** A short Markdown table for the model, or a clear note when there is nothing to show. */
/** 2026-03 or 2026-03-31: ours, so it needs no quotes. */
const isDate = (value: string) => /^\d{4}-\d{2}(-\d{2})?$/.test(value);

export function answerText(result: AnswerBusinessQuestionOutput): string {
  const range = result.from || result.to ? ` (${result.from ?? "start"} to ${result.to ?? "latest"})` : "";
  const heading = `${result.title}${range}`;
  // average_order_value always returns one row; with no orders its count is 0.
  const empty = result.rows.length === 0 || (result.question === "average_order_value" && result.rows[0].orders === 0);
  if (empty) {
    return `${heading}: no matching sales for your company. If your company has no sales data yet, an admin can copy the sample data in with the seed script.`;
  }
  const header = `| ${result.columns.join(" | ")} |\n| ${result.columns.map(() => "---").join(" | ")} |`;
  const body = result.rows.map((row) => `| ${result.columns.map((c) => (typeof row[c] === "string" && !isDate(row[c]) ? quotedCell(row[c]) : (row[c] ?? ""))).join(" | ")} |`).join("\n");
  return `${heading}\n\n${header}\n${body}${DATA_NOTICE}`;
}
