// The hardest case for the planner: Postgres counted its rows before this
// company joined, so it expects the company to have almost none and may choose
// a plan that repeats a whole join for every product or customer.
import { env } from "cloudflare:test";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-my-company";
import { forTenant, type Db } from "../src/db";
import { newestOrder, readPage } from "../src/reports/store";
import { answerBusinessQuestion, answerBusinessQuestionInput, QUESTION_NAMES } from "../src/tools/business-questions";
import { compareDesigns, compareDesignsInput } from "../src/tools/compare-designs";
import { getSalesSummary, salesSummaryInput } from "../src/tools/sales-summary";
import { ownerClient, shared } from "./helpers/companies";

const TABLES = ["orders", "order_items", "products", "categories", "customers"];
// The company has 452 orders and 1,130 lines. Joining them the slow way once
// reads about half a million rows; doing that again per product reads 8 million.
const LIMIT = 1_000_000;
const org = crypto.randomUUID();
let superuser: Client;

beforeAll(async () => {
  superuser = new Client({ connectionString: (env as unknown as { TEST_SUPERUSER_URL: string }).TEST_SUPERUSER_URL });
  superuser.on("error", () => {});
  await superuser.connect();
  const owner = await ownerClient();
  try {
    for (const table of TABLES) await superuser.query(`ALTER TABLE ${table} SET (autovacuum_enabled = false)`);
    await seedCompany(owner, crypto.randomUUID());
    await superuser.query(`ANALYZE ${TABLES.join(", ")}`);
    await seedCompany(owner, org);
  } finally {
    await owner.end();
  }
});

afterAll(async () => {
  for (const table of TABLES) await superuser.query(`ALTER TABLE ${table} RESET (autovacuum_enabled)`);
  await superuser.query(`ANALYZE ${TABLES.join(", ")}`); // the next test files get normal plans again
  await superuser.end();
});

interface Plan { "Actual Rows": number; "Actual Loops": number; "Rows Removed by Filter"?: number; "Relation Name"?: string; Plans?: Plan[] }

/** How many table rows a plan reads, counting a row again each time it is read again. */
function rowsRead(plan: Plan): number {
  const own = plan["Relation Name"] ? (plan["Actual Rows"] + (plan["Rows Removed by Filter"] ?? 0)) * plan["Actual Loops"] : 0;
  return (plan.Plans ?? []).reduce((sum, child) => sum + rowsRead(child), own);
}

/** The largest number of rows any one query of this tool reads. Unlike the time, it doesn't depend on how busy the computer is. */
async function mostRowsRead(work: (db: Db) => Promise<unknown>): Promise<number> {
  let most = 0;
  await forTenant(
    shared(org),
    async (db) =>
      work({
        query: async (sql: string, params?: unknown[]) => {
          if (/^\s*(SELECT|WITH)/.test(sql)) {
            const [row] = await db.query<{ "QUERY PLAN": { Plan: Plan }[] }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params);
            most = Math.max(most, rowsRead(row["QUERY PLAN"][0].Plan));
          }
          return db.query(sql, params);
        },
      } as Db),
    { write: true },
  );
  return most;
}

for (const question of QUESTION_NAMES) {
  it(`answer_business_question ${question}`, async () => {
    expect(await mostRowsRead((db) => answerBusinessQuestion(db, org, answerBusinessQuestionInput.parse({ question })))).toBeLessThan(LIMIT);
  });
}
for (const question of ["total_revenue", "monthly_revenue", "top_products", "revenue_by_category", "top_customers"] as const) {
  it(`compare_designs ${question}`, async () => {
    expect(await mostRowsRead((db) => compareDesigns(db, org, compareDesignsInput.parse({ question })))).toBeLessThan(LIMIT);
  });
}
for (const groupBy of ["month", "product", "customer"] as const) {
  it(`get_sales_summary by ${groupBy}`, async () => {
    expect(await mostRowsRead((db) => getSalesSummary(db, org, salesSummaryInput.parse({ groupBy })))).toBeLessThan(LIMIT);
  });
}
it("one page of a yearly report", async () => {
  expect(await mostRowsRead(async (db) => readPage(db, org, { reportId: crypto.randomUUID(), year: 2026, after: 0, upTo: await newestOrder(db, org), size: 500, page: 1 }))).toBeLessThan(LIMIT);
});
