// The three search tools, called as a client would, by two companies with
// their own policies. The test embedder shows the wiring is right; how good
// the real model is gets measured by npm run eval:retrieval.
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import aliceCredit from "../../policies/alice-shared/credit-terms.md?raw";
import aliceDiscounts from "../../policies/alice-shared/discounts.md?raw";
import aliceReturns from "../../policies/alice-shared/returns.md?raw";
import bobCredit from "../../policies/bob-enterprise/credit-terms.md?raw";
import bobDiscounts from "../../policies/bob-enterprise/discounts.md?raw";
import bobReturns from "../../policies/bob-enterprise/returns.md?raw";
import questionSet from "../../evals/retrieval.json";
import { loadCompany } from "../../scripts/embed";
import { seedCompany } from "../../scripts/seed-my-company";
import { forTenant, type Db } from "../../src/db";
import { splitPolicy } from "../../src/search/policy-text";
import { testEmbedder } from "../../src/search/test-embedder";
import { MAX_CHARACTERS, MAX_RULES, MAX_RULE_CHARACTERS } from "../../src/tools/add-policy-document";
import { findPassages } from "../../src/tools/policy-search";
import { nearestProducts } from "../../src/tools/product-search";
import { callTool, ownerClient, shared } from "../helpers/companies";
import { signUpAndConnect, type SignedIn } from "../helpers/mcp-client";

const testEnv = env as unknown as { AUTH_DB: D1Database };
const policies = (discounts: string, returns: string, credit: string) => [
  { documentId: "discounts", ...splitPolicy(discounts) },
  { documentId: "returns", ...splitPolicy(returns) },
  { documentId: "credit-terms", ...splitPolicy(credit) },
];
const ALICE_POLICIES = policies(aliceDiscounts, aliceReturns, aliceCredit);
const BOB_POLICIES = policies(bobDiscounts, bobReturns, bobCredit);

type Passage = { documentId: string; title: string; line: number; content: string; similarity: number };

let alice: SignedIn;
let bob: SignedIn;

const ask = async (user: SignedIn, question: string) =>
  (await callTool(user, "search_sales_policy", { question })).structuredContent as { abstained: boolean; message: string; passages: Passage[] };

beforeAll(async () => {
  [alice, bob] = [await signUpAndConnect(), await signUpAndConnect()];
  const owner = await ownerClient();
  try {
    for (const [user, own] of [[alice, ALICE_POLICIES], [bob, BOB_POLICIES]] as const) {
      await seedCompany(owner, user.orgId);
      await loadCompany(owner, user.orgId, own, testEmbedder);
    }
  } finally {
    await owner.end();
  }
});

describe("search_sales_policy", () => {
  it("answers the same question with each company's own rule, cited by document and line", async () => {
    const question = "What discount can a new customer get on their first order?";
    const [a, b] = [await ask(alice, question), await ask(bob, question)];
    expect(a.abstained).toBe(false);
    expect(a.passages[0]).toMatchObject({ documentId: "discounts", title: "Discounts", line: 3, content: expect.stringContaining("15%") });
    expect(b.passages).toContainEqual(expect.objectContaining({ documentId: "discounts", line: 3, content: expect.stringContaining("10%") }));
  });

  it("answers the fixed questions as the eval does, through the real tool and its SQL", async () => {
    for (const { company, question, expect: want } of questionSet.questions) {
      const { abstained, passages } = await ask(company === "alice-shared" ? alice : bob, question);
      if (want === "abstain") expect(abstained, question).toBe(true);
      else expect(passages.map((p) => `${p.documentId}:${p.line}`), question).toContain(`${(want as { document: string }).document}:${(want as { line: number }).line}`);
    }
  }, 30_000);

  it("returns at most three, nearest first, all at or above the threshold", async () => {
    const { passages } = await ask(alice, "discount customer order returned delivery invoice paid");
    const scores = passages.map((p) => p.similarity);
    expect(passages.length).toBeGreaterThan(0);
    expect(passages.length).toBeLessThanOrEqual(3);
    expect(scores).toEqual([...scores].sort((x, y) => y - x));
    expect(Math.min(...scores)).toBeGreaterThanOrEqual(0.3);
  });

  it("abstains when nothing is close, and says so instead of offering the nearest wrong rule", async () => {
    const result = await callTool(alice, "search_sales_policy", { question: "What is the capital of France?" });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(result.content[0].text).toMatch(/don't cover it/);
  });

  it("never returns another company's rule, whatever is asked", async () => {
    // Every rule of the other company, word for word: the best possible match, if it could be reached.
    const text = (all: typeof ALICE_POLICIES) => all.flatMap((p) => p.passages.map((r) => r.content));
    for (const [user, own, other] of [[alice, ALICE_POLICIES, BOB_POLICIES], [bob, BOB_POLICIES, ALICE_POLICIES]] as const) {
      const answers = await Promise.all(text(other).map((rule) => ask(user, rule)));
      const returned = answers.flatMap((a) => a.passages.map((p) => p.content));
      expect(returned.length).toBeGreaterThan(0); // the search does find the company's own rules
      for (const content of returned) expect(text(own)).toContain(content);
    }
  }, 60_000);

  it("a search that lost its company filter still returns only the caller's rows (row-level security)", async () => {
    const broken = (db: Db): Db => ({
      query: (sql, params) => {
        const planted = sql.replaceAll(/\b(?:\w+\.)?org_id = \$1/g, "$1::text IS NOT NULL");
        expect(planted).not.toBe(sql);
        return db.query(planted, params);
      },
    });
    const bobsRule = BOB_POLICIES[0].passages[0].content;
    const question = { embedding: (await testEmbedder.embed([bobsRule]))[0], model: testEmbedder.model, text: "syrup 750ml" };
    const found = await forTenant(shared(alice.orgId), (db) => findPassages(broken(db), alice.orgId, question));
    expect(found.passages.length).toBeGreaterThan(0);
    expect(JSON.stringify(found)).not.toContain(bobsRule);
    const products = await forTenant(shared(alice.orgId), (db) => nearestProducts(broken(db), alice.orgId, question));
    expect(products.notSearched).toBe(0); // 16 of Alice's own, none of anyone else's
    expect(products.products.map((p) => p.name).sort()).toEqual(["Caramel Syrup 750ml", "Vanilla Syrup 750ml"]); // once each: Bob has them too
  });

  it("says a company has no policies, instead of guessing", async () => {
    const newcomer = await signUpAndConnect();
    expect(await ask(newcomer, "Can I give a discount?")).toMatchObject({ abstained: true, passages: [], message: expect.stringContaining("no policies loaded") });
  });

  it("refuses to compare numbers from two models", async () => {
    const other = { embedding: new Array(1024).fill(1), model: "@cf/baai/bge-m3" };
    await expect(forTenant(shared(alice.orgId), (db) => findPassages(db, alice.orgId, other))).rejects.toThrow(/different model/);
  });
});

describe("find_products", () => {
  it("finds a product by what it is for, not by its name", async () => {
    const result = await callTool(alice, "find_products", { need: "covers to stop drinks spilling" });
    expect(result.structuredContent).toMatchObject({ abstained: false, notSearched: 0 });
    expect(result.structuredContent.products[0]).toMatchObject({ name: "Takeaway Lids 12oz (100)", category: "Packaging", listPrice: 3.25 });
  });

  it.each([
    ["Lids 12oz (100)", ["Takeaway Lids 12oz (100)"]],
    ["syrup 750ml", ["Caramel Syrup 750ml", "Vanilla Syrup 750ml"]],
    ["Milk 1L 12-pack", ["Whole Milk 1L (12-pack)"]],
  ])("finds %s by the words and size in its name", async (need, names) => {
    const { products } = (await callTool(alice, "find_products", { need })).structuredContent as { products: { name: string; matchedBy: string }[] };
    expect(products.filter((p) => p.matchedBy === "words").map((p) => p.name).sort()).toEqual(names);
    expect(products[0].matchedBy).toBe("words");
  });

  it("abstains when the catalog has nothing like it", async () => {
    const { structuredContent } = await callTool(alice, "find_products", { need: "a laptop charger" });
    expect(structuredContent).toMatchObject({ abstained: true, products: [] });
  });

  it("says how many products it couldn't search", async () => {
    const newcomer = await signUpAndConnect();
    const owner = await ownerClient();
    try {
      await seedCompany(owner, newcomer.orgId); // seeded, not embedded
    } finally {
      await owner.end();
    }
    const { structuredContent } = await callTool(newcomer, "find_products", { need: "covers to stop drinks spilling" });
    expect(structuredContent).toMatchObject({ abstained: true, notSearched: 16, message: expect.stringContaining("incomplete") });
  });
});

describe("add_policy_document", () => {
  const add = (user: SignedIn, text: string, documentId = "gift-cards") => callTool(user, "add_policy_document", { documentId, title: "Gift cards", text });

  it("adds a document that can be searched at once, for the admin's company only", async () => {
    const added = await add(alice, "# Gift cards\n\n1. A gift card expires after two years.\n2. Gift cards can't be exchanged for cash.");
    expect(added.structuredContent).toEqual({ documentId: "gift-cards", title: "Gift cards", rules: 2, replaced: false });
    expect((await ask(alice, "When does a gift card expire?")).passages[0]).toMatchObject({ documentId: "gift-cards", line: 3 });
    expect(JSON.stringify(await ask(bob, "When does a gift card expire?"))).not.toContain("gift card");
  });

  it("replaces the previous version, leaving no old rule to be found, and no one else's document", async () => {
    await add(bob, "1. Bob's gift card expires after nine months.");
    const again = await add(alice, "1. A gift card expires after five years.");
    expect(again.structuredContent).toMatchObject({ rules: 1, replaced: true });
    const found = JSON.stringify(await ask(alice, "When does a gift card expire? Can it be exchanged for cash?"));
    expect(found).toContain("five years");
    expect(found).not.toMatch(/two years|exchanged for cash|nine months/);
    expect(JSON.stringify(await ask(bob, "When does a gift card expire?"))).toContain("nine months");
  });

  it.each([
    ["too many characters", "1. A gift card is free.\n".repeat(MAX_CHARACTERS / 20), /too large: the limit is \d+ characters/],
    ["too many rules", "1. A.\n".repeat(MAX_RULES + 1), /too large: 201 rules/],
    ["one very long rule", `1. Fine.\n2. ${"long ".repeat(MAX_RULE_CHARACTERS / 4)}`, /line 2 is too long/],
    ["no rules", "# Only a title\n", /no rules/],
  ])("refuses a document with %s, and keeps the version there was", async (_name, text, message) => {
    const before = await ask(alice, "When does a gift card expire?");
    const refused = await add(alice, text);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(message);
    expect(refused.content[0].text).toMatch(/Nothing was saved/);
    expect(await ask(alice, "When does a gift card expire?")).toEqual(before);
  });

  it("refuses a member, who can still search", async () => {
    const user = await signUpAndConnect();
    await testEnv.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ?').bind("member", user.userId).run();
    const refused = await add(user, "1. Everything is free.");
    expect(refused.content[0].text).toMatch(/^403 Forbidden: add_policy_document needs the admin role/);
    expect(await ask(user, "Is everything free?")).toMatchObject({ abstained: true, passages: [] });
  });
});
