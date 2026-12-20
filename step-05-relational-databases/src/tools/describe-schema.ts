// describe_schema: the business tables, their columns and keys, read from
// Postgres's own catalog so the answer is always what the database enforces.
// Fixed SQL only; the one input is an optional table name from an enum.
import { z } from "zod";
import type { Db } from "../db";

// The tables the model may ask about, and what each one is for.
const TABLES = {
  customers: { schema: "public", purpose: "The businesses your company sells to: one row per customer, with its email and city stored once." },
  categories: { schema: "public", purpose: "Product categories (Coffee, Dairy, ...): one row per category." },
  products: { schema: "public", purpose: "The catalog: one row per product, with its category and today's list price." },
  orders: { schema: "public", purpose: "One row per order: its number, date and the customer who placed it." },
  order_items: {
    schema: "public",
    purpose: "The lines of each order: which product, how many, and the unit price actually paid (kept on purpose, so old orders keep their price when the catalog changes).",
  },
  flat_sales: {
    schema: "staging",
    purpose: "Stockroom's original sample spreadsheet, one row per order line with customer and product details repeated. Shared sample data, not your company's; kept to compare designs.",
  },
} as const;

export const TABLE_NAMES = Object.keys(TABLES) as [keyof typeof TABLES, ...(keyof typeof TABLES)[]];

export const describeSchemaInput = z.object({
  table: z
    .enum(TABLE_NAMES)
    .optional()
    .describe("One table to describe. Leave out to describe all six."),
});

const tableSchema = z.object({
  name: z.string(),
  schema: z.string(),
  purpose: z.string(),
  rows: z.number().int(),
  rowsScope: z.enum(["your company", "shared sample sheet"]),
  columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
  primaryKey: z.string().nullable(),
  foreignKeys: z.array(z.string()),
  unique: z.array(z.string()),
  checks: z.array(z.string()),
});

export const describeSchemaOutput = z.object({ tables: z.array(tableSchema) });
export type DescribeSchemaOutput = z.infer<typeof describeSchemaOutput>;

const COLUMNS_SQL = `
  SELECT c.relname AS table_name, a.attname AS name,
         format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable
  FROM pg_attribute a
  JOIN pg_class c     ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname || '.' || c.relname = ANY($1::text[]) AND a.attnum > 0 AND NOT a.attisdropped
  ORDER BY c.relname, a.attnum`;

// p = primary key, f = foreign key, u = unique, c = check.
const CONSTRAINTS_SQL = `
  SELECT c.relname AS table_name, con.contype AS kind, pg_get_constraintdef(con.oid) AS definition
  FROM pg_constraint con
  JOIN pg_class c     ON c.oid = con.conrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname || '.' || c.relname = ANY($1::text[]) AND con.contype IN ('p', 'f', 'u', 'c')
  ORDER BY c.relname, con.contype, con.conname`;

// Row counts: the caller's own company for the business tables, and the
// whole sheet for the shared sample. $1 is always the verified company.
const COUNTS_SQL = `
  SELECT 'customers' AS table_name, count(*)::int AS rows FROM customers WHERE org_id = $1
  UNION ALL SELECT 'categories', count(*)::int FROM categories WHERE org_id = $1
  UNION ALL SELECT 'products', count(*)::int FROM products WHERE org_id = $1
  UNION ALL SELECT 'orders', count(*)::int FROM orders WHERE org_id = $1
  UNION ALL SELECT 'order_items', count(*)::int FROM order_items WHERE org_id = $1
  UNION ALL SELECT 'flat_sales', count(*)::int FROM staging.flat_sales`;

export async function describeSchema(
  db: Db,
  orgId: string,
  input: z.infer<typeof describeSchemaInput>,
): Promise<DescribeSchemaOutput> {
  const names = input.table ? [input.table] : TABLE_NAMES;
  const qualified = names.map((name) => `${TABLES[name].schema}.${name}`);

  const columns = await db.query<{ table_name: string; name: string; type: string; nullable: boolean }>(COLUMNS_SQL, [qualified]);
  const constraints = await db.query<{ table_name: string; kind: string; definition: string }>(CONSTRAINTS_SQL, [qualified]);
  const counts = await db.query<{ table_name: string; rows: number }>(COUNTS_SQL, [orgId]);

  const tables = names.map((name) => {
    const own = constraints.filter((c) => c.table_name === name);
    const pick = (kind: string) => own.filter((c) => c.kind === kind).map((c) => c.definition);
    return {
      name,
      schema: TABLES[name].schema,
      purpose: TABLES[name].purpose,
      rows: counts.find((c) => c.table_name === name)?.rows ?? 0,
      rowsScope: name === "flat_sales" ? ("shared sample sheet" as const) : ("your company" as const),
      columns: columns.filter((c) => c.table_name === name).map(({ name, type, nullable }) => ({ name, type, nullable })),
      primaryKey: pick("p")[0] ?? null,
      foreignKeys: pick("f"),
      unique: pick("u"),
      checks: pick("c"),
    };
  });
  return { tables };
}

/** A short text version for the model and for clients that don't read structured content. */
export function describeSchemaText(result: DescribeSchemaOutput): string {
  return result.tables
    .map((t) => {
      const cols = t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " NOT NULL"}`).join(", ");
      const keys = [t.primaryKey, ...t.foreignKeys, ...t.unique].filter(Boolean).join("; ");
      return `${t.schema}.${t.name} (${t.rows} rows, ${t.rowsScope}): ${t.purpose}\n  Columns: ${cols}\n  Keys: ${keys || "none"}`;
    })
    .join("\n\n");
}
