// The query check (book lesson 19.12): does every tool query filter by the
// company ITSELF, without leaning on row-level security?
//
// Each tool's query function runs twice for Alice:
//   1. as the test superuser, which row-level security doesn't filter, so
//      only the query's own "org_id = $1" keeps Bob's rows out;
//   2. through forTenant as the connector, with row-level security on.
// The answers must be identical. A query that forgets org_id still gives the
// right answer under row-level security (so the data matrix passes), but as
// the superuser it picks up Bob's rows, and this test fails. That is the one
// bug only this check catches (planted bug 3 in NOTES.md).
//
// The superuser is test-only (TEST_SUPERUSER_URL): the Worker never has it.
import { env } from "cloudflare:test";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client, type QueryResultRow } from "pg";
import { forTenant, type Db } from "../src/db";
import { describeSchema, describeSchemaInput } from "../src/tools/describe-schema";
import { answerBusinessQuestion, answerBusinessQuestionInput, QUESTION_NAMES } from "../src/tools/business-questions";
import { compareDesigns, compareDesignsInput } from "../src/tools/compare-designs";
import { listOrders, listOrdersInput } from "../src/tools/orders";
import { getSalesSummary, salesSummaryInput } from "../src/tools/sales-summary";
import { getOrderForm, orderFormInput } from "../src/tools/order-form";
import { createOrder, createOrderInput } from "../src/tools/create-order";
import { describeDraft, orderFromDraft } from "../src/tools/draft-order";
import type { Draft } from "../src/state/user-state";
import { findPassages, type EmbeddedQuestion } from "../src/tools/policy-search";
import { nearestProducts } from "../src/tools/product-search";
import { testEmbedder } from "../src/search/test-embedder";
import { ToolInputError } from "../src/tools/errors";
import { readPlaybook } from "../src/tools/playbook";
import { applyChange, findBilling, openCheckouts, saveCheckout } from "../src/billing/store";
import { recordImport } from "../src/tools/bulk-import";
import { importStatus } from "../src/tools/import-status";
import { eventsAfter, findEvent, recentEvents, startingPoint } from "../src/events/outbox";
import { giveUpRows, refuseRows, saveRows } from "../src/imports/store";
import { askAboutSize, calendarYear, continueBuilding, countOrders, endReport, findReport, newestOrder, publishReport, readPage, recordReport, saveReport } from "../src/reports/store";
import { addPages } from "../src/reports/totals";
import { BOB_EMAIL, BOB_PRODUCT, MARKER, setUpTwoCompanies, shared, type TwoCompanies } from "./helpers/companies";

const testEnv = env as unknown as { TEST_SUPERUSER_URL: string };

/** Someone in this company, as an order's events need to know. */
const by = (orgId: string) => ({ orgId, userId: "someone", requestId: crypto.randomUUID() });

let c: TwoCompanies;
let superuser: Client;
let unfiltered: Db; // queries here see every company's rows

beforeAll(async () => {
  c = await setUpTwoCompanies();
  superuser = new Client({ connectionString: testEnv.TEST_SUPERUSER_URL });
  superuser.on("error", () => {});
  await superuser.connect();
  unfiltered = {
    query: async <Row extends QueryResultRow>(sql: string, params: unknown[] = []) => (await superuser.query<Row>(sql, params)).rows,
  };
});

afterAll(async () => {
  await superuser.end();
});

/** Runs one query function both ways and requires the same answer. */
async function sameBothWays<I, O>(fn: (db: Db, orgId: string, input: I) => Promise<O>, input: I): Promise<O> {
  const withoutRls = await fn(unfiltered, c.aliceOrg, input);
  const withRls = await forTenant(shared(c.aliceOrg), (db) => fn(db, c.aliceOrg, input));
  expect(withoutRls).toEqual(withRls);
  return withRls;
}

describe("the check is real", () => {
  it("the superuser really does see Bob's rows, so a missing org_id would show", async () => {
    const rows = await unfiltered.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [c.bobOrg]);
    expect(rows[0].n).toBe(1);
  });
});

describe("every tool query filters by the company itself", () => {
  it("describe_schema", async () => {
    await sameBothWays(describeSchema, describeSchemaInput.parse({}));
  });

  for (const question of QUESTION_NAMES) {
    it(`answer_business_question: ${question}`, async () => {
      await sameBothWays(answerBusinessQuestion, answerBusinessQuestionInput.parse({ question, limit: 20 }));
    });
  }

  for (const question of ["total_revenue", "monthly_revenue", "top_products", "revenue_by_category", "top_customers"] as const) {
    it(`compare_designs: ${question}`, async () => {
      await sameBothWays(compareDesigns, compareDesignsInput.parse({ question }));
    });
  }

  it("list_orders: first page, next page and every filter", async () => {
    const first = await sameBothWays(listOrders, listOrdersInput.parse({ limit: 50 }));
    await sameBothWays(listOrders, listOrdersInput.parse({ limit: 50, cursor: first.nextCursor! }));
    await sameBothWays(listOrders, listOrdersInput.parse({ from: "2026-06-01", to: "2026-06-30" }));
    await sameBothWays(listOrders, listOrdersInput.parse({ customer: "a" }));
    await sameBothWays(listOrders, listOrdersInput.parse({ product: "a" }));
  });

  for (const groupBy of ["month", "product", "customer"] as const) {
    it(`get_sales_summary: ${groupBy}`, async () => {
      await sameBothWays(getSalesSummary, salesSummaryInput.parse({ groupBy, limit: 24 }));
    });
  }

  it("open_order_form", async () => {
    const form = await sameBothWays(getOrderForm, orderFormInput.parse({}));
    expect(form.totalCustomers).toBeGreaterThan(0);
    expect(form.totalProducts).toBeGreaterThan(0);
  });

  it("the company-playbook skill", async () => {
    const read = (db: Db, orgId: string) => readPlaybook(db, orgId);
    expect((await sameBothWays(read, {}))?.monthlySalesTarget).toBe(3000);
    expect(JSON.stringify(await readPlaybook(unfiltered, c.bobOrg))).toContain(MARKER);
  });

  it("search_sales_policy and find_products, asked for exactly what Bob has", async () => {
    // Bob's row is the nearest there is, so a query without org_id would return it.
    const question = async (text: string): Promise<EmbeddedQuestion & { text: string }> => ({ embedding: (await testEmbedder.embed([text]))[0], model: testEmbedder.model, text });
    expect(JSON.stringify(await sameBothWays(findPassages, await question(`${MARKER} rule`)))).not.toContain(MARKER);
    expect(JSON.stringify(await sameBothWays(nearestProducts, await question(`${MARKER} thing`)))).not.toContain(MARKER);
    await sameBothWays(nearestProducts, await question(BOB_PRODUCT)); // by words
    await sameBothWays(nearestProducts, await question("syrup 750ml"));
    // Control: without the company filter's help, the superuser can see Bob's rows.
    expect(JSON.stringify(await findPassages(unfiltered, c.bobOrg, await question(`${MARKER} rule`)))).toContain(MARKER);
  });

  it("view_draft and submit_draft, with Bob's customer, product and saved draft ID in the draft", async () => {
    const draft: Draft = { id: crypto.randomUUID(), customerEmail: BOB_EMAIL, orderDate: null, lines: [{ product: BOB_PRODUCT, quantity: 1 }], updatedAt: Date.now() };
    const seen = await sameBothWays((db, orgId) => describeDraft(db, orgId, draft), {});
    expect(seen).toMatchObject({ customer: { name: null }, lines: [{ unitPrice: null }] });
    // In a transaction that is always rolled back: Bob's order gets this draft ID.
    await superuser.query("BEGIN");
    try {
      await superuser.query("UPDATE orders SET draft_id = $2 WHERE org_id = $1", [c.bobOrg, draft.id]);
      expect((await orderFromDraft(unfiltered, by(c.bobOrg), draft)).orderNumber).toContain(MARKER); // control
      await expect(orderFromDraft(unfiltered, by(c.aliceOrg), draft)).rejects.toBeInstanceOf(ToolInputError);
    } finally {
      await superuser.query("ROLLBACK");
    }
  });

  it("imports: Bob's import, customer and product stay out of reach, even without row-level security", async () => {
    // As the superuser, in a transaction that is always rolled back.
    await superuser.query("BEGIN");
    try {
      const importId = crypto.randomUUID();
      const start = { importId, userId: "u", fileHash: "h", totalRows: 1, plan: "team" as const };
      expect(await recordImport(unfiltered, c.bobOrg, start)).toBeNull();
      const row = { row: 2, cells: ["2025-03-01", BOB_EMAIL, BOB_PRODUCT, "1", "1"] };
      const [aliceOwner, bobOwner] = [c.aliceOrg, c.bobOrg].map((orgId) => ({ orgId, userId: "u" }));

      // The same file is new to Alice, and so is the import.
      await expect(importStatus(unfiltered, c.aliceOrg, { userId: "u", importId })).rejects.toBeInstanceOf(ToolInputError);
      for (const attempt of [saveRows(unfiltered, aliceOwner, importId, [row]), giveUpRows(unfiltered, aliceOwner, importId, [row], "x")]) {
        expect(await attempt).toEqual({ outcome: "unknown import" });
      }
      await refuseRows(unfiltered, aliceOwner, importId, [row], "x");
      const own = crypto.randomUUID();
      expect(await recordImport(unfiltered, c.aliceOrg, { ...start, importId: own })).toBeNull();
      expect(await saveRows(unfiltered, aliceOwner, own, [row])).toEqual({ outcome: "saved", saved: 0, failed: 1 });

      expect(await saveRows(unfiltered, bobOwner, importId, [row])).toEqual({ outcome: "saved", saved: 1, failed: 0 }); // control
      expect(await importStatus(unfiltered, c.aliceOrg, { userId: "u" })).toMatchObject({ importId: own, rowsDone: 0, rowsFailed: 1 });
    } finally {
      await superuser.query("ROLLBACK");
    }
  });

  it("reports: Bob's report, orders and names stay out of reach, even without row-level security", async () => {
    // As the superuser, in a transaction that is always rolled back.
    await superuser.query("BEGIN");
    try {
      const reportId = crypto.randomUUID();
      const [{ year }] = await unfiltered.query<{ year: number }>("SELECT extract(year FROM order_date)::int AS year FROM orders WHERE org_id = $1", [c.bobOrg]);
      const pageOf = async (orgId: string) => readPage(unfiltered, orgId, { reportId, ...calendarYear(year), after: 0, upTo: Math.max(await newestOrder(unfiltered, c.aliceOrg), await newestOrder(unfiltered, c.bobOrg)), size: 500, page: 1 });
      const [alicePage, bobPage] = [await pageOf(c.aliceOrg), await pageOf(c.bobOrg)];
      expect(bobPage.byCustomer).toHaveLength(1); // control
      const both = await unfiltered.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND extract(year FROM order_date) = $2", [c.aliceOrg, year]);
      expect(addPages([alicePage]).total.orders).toBe(both[0].n);

      expect(await recordReport(unfiltered, c.bobOrg, { reportId, userId: "u", plan: "team", ...calendarYear(year) })).toBeNull();
      expect(await recordReport(unfiltered, c.aliceOrg, { reportId: crypto.randomUUID(), userId: "u", plan: "team", ...calendarYear(year) })).toBeNull(); // his open report doesn't block hers
      const totals = addPages([bobPage]);
      expect(await countOrders(unfiltered, c.bobOrg, reportId, calendarYear(year), 1e9)).toBe(1);
      expect(await countOrders(unfiltered, c.aliceOrg, reportId, calendarYear(year), 1e9)).toBe(both[0].n);
      await askAboutSize(unfiltered, c.aliceOrg, reportId);
      expect(await findReport(unfiltered, c.bobOrg, reportId)).toMatchObject({ status: "building", orders: 1 });
      await askAboutSize(unfiltered, c.bobOrg, reportId);
      await continueBuilding(unfiltered, c.aliceOrg, reportId);
      expect((await findReport(unfiltered, c.bobOrg, reportId))?.status).toBe("confirming");
      await continueBuilding(unfiltered, c.bobOrg, reportId);
      expect(await findReport(unfiltered, c.aliceOrg, reportId)).toBeNull();
      await saveReport(unfiltered, c.aliceOrg, reportId, totals);
      expect(await endReport(unfiltered, c.aliceOrg, reportId, "failed", "x")).toBe(false);
      expect(await publishReport(unfiltered, c.aliceOrg, reportId, "u")).toBeNull();
      expect((await findReport(unfiltered, c.bobOrg, reportId))?.status).toBe("building"); // none of it touched his

      await saveReport(unfiltered, c.bobOrg, reportId, totals);
      expect(JSON.stringify((await findReport(unfiltered, c.bobOrg, reportId))?.summary)).toContain(MARKER); // control
      expect(await publishReport(unfiltered, c.bobOrg, reportId, "u")).toBe("published");
    } finally {
      await superuser.query("ROLLBACK");
    }
  });

  it("create_order: finds neither Bob's customer nor Bob's product, even without row-level security", async () => {
    // As the superuser, in a transaction that is always rolled back.
    for (const input of [
      { customerEmail: BOB_EMAIL, lines: [{ product: "Espresso Blend 1kg", quantity: 1 }] },
      { customerEmail: (await listOrders(unfiltered, c.aliceOrg, listOrdersInput.parse({ limit: 1 }))).orders[0].customerEmail, lines: [{ product: BOB_PRODUCT, quantity: 1 }] },
    ]) {
      await superuser.query("BEGIN");
      try {
        await expect(createOrder(unfiltered, by(c.aliceOrg), createOrderInput.parse(input))).rejects.toBeInstanceOf(ToolInputError);
      } finally {
        await superuser.query("ROLLBACK");
      }
    }
  });
});

describe("the billing queries", () => {
  it("find and change only the caller's own plan and payments, even without row-level security", async () => {
    // As the superuser, in a transaction that is always rolled back.
    await superuser.query("BEGIN");
    try {
      const bobs = await findBilling(unfiltered, c.bobOrg);
      expect(bobs.subscription).toBe(`sub_${c.bobOrg}`); // control
      expect((await findBilling(unfiltered, c.aliceOrg)).subscription).toBe(`sub_${c.aliceOrg}`);

      const page = { id: "cs_test_bobs_page", url: "https://checkout.stripe.com/x", expiresAt: new Date(Date.now() + 60_000) };
      await saveCheckout(unfiltered, c.bobOrg, "u", "pro", page);
      expect(await openCheckouts(unfiltered, c.bobOrg)).toEqual([page.id]);
      expect(await openCheckouts(unfiltered, c.aliceOrg)).toEqual([]);

      // Alice's company gets a message about Bob's subscription, and one about his payment page.
      const subscription = { id: bobs.subscription!, customer: "cus_x", itemId: "si_x", plan: "pro" as const, status: "ended" as const, renewsAt: null, endsAt: null };
      const change = { eventId: "evt_1", type: "customer.subscription.deleted", happenedAt: new Date(), checkout: null, subscription };
      expect(await applyChange(unfiltered, c.aliceOrg, change)).toBe("other_subscription");
      expect(await applyChange(unfiltered, c.aliceOrg, { ...change, eventId: "evt_2", checkout: page.id, subscription: { ...subscription, id: "sub_new123", status: "active" } })).toBe("applied");
      expect(await openCheckouts(unfiltered, c.bobOrg)).toEqual([page.id]);
      expect(await findBilling(unfiltered, c.bobOrg)).toEqual(bobs);
    } finally {
      await superuser.query("ROLLBACK");
    }
  });
});

describe("the events queries", () => {
  it("find only the caller's own events, even without row-level security", async () => {
    const [aliceEvents, bobEvents] = await Promise.all([c.aliceOrg, c.bobOrg].map((orgId) => recentEvents(unfiltered, orgId, { limit: 50 })));
    expect(bobEvents).toHaveLength(1);
    expect(JSON.stringify(aliceEvents)).not.toContain(MARKER);
    const bobs = bobEvents[0].eventId;
    expect(await findEvent(unfiltered, c.aliceOrg, bobs)).toBeNull();
    expect(await findEvent(unfiltered, c.bobOrg, bobs)).not.toBeNull(); // control
    expect(JSON.stringify(await eventsAfter(unfiltered, c.aliceOrg, "order.created", {}, 0, 50))).not.toContain(MARKER);
    await sameBothWays((db, orgId, input) => recentEvents(db, orgId, input), { limit: 50 });
    await sameBothWays((db, orgId) => startingPoint(db, orgId, "order.created", {}, null), {});
    // As an event ID, another company's changes nothing.
    expect(await recentEvents(unfiltered, c.aliceOrg, { after: bobs, limit: 50 })).toEqual(aliceEvents);
  });
});
