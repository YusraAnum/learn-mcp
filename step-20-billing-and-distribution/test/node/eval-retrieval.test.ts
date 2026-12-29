// The gate CI relies on: does it really fail when retrieval gets worse?
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import set from "../../evals/retrieval.json";
import { evaluate, passes, regressions, score, type QuestionSet } from "../../scripts/eval-retrieval";
import { WORKERS_AI_MODEL, type Embedder } from "../../src/search/embedder";
import { testEmbedder } from "../../src/search/test-embedder";

const { baseline, questions } = set as unknown as QuestionSet;
const POLICIES = join(import.meta.dirname, "..", "..", "policies");

describe("the question set", () => {
  it("has six questions per company: five the policies answer and one they don't", () => {
    for (const company of ["alice-shared", "bob-enterprise"]) {
      const own = questions.filter((q) => q.company === company);
      expect([own.length, own.filter((q) => q.expect === "abstain").length], company).toEqual([6, 1]);
    }
  });

  it("asks both companies one question whose rule differs", () => {
    const [a, b] = ["alice-shared", "bob-enterprise"].map((c) => questions.filter((q) => q.company === c).map((q) => q.question));
    expect(a.some((question) => b.includes(question))).toBe(true);
  });

  it("has a baseline for the real model and the test one", () => {
    expect(Object.keys(baseline).sort()).toEqual([WORKERS_AI_MODEL, testEmbedder.model].sort());
  });
});

describe("the gate", () => {
  it("passes today", async () => {
    expect(regressions(score(await evaluate(questions, testEmbedder, POLICIES)), baseline[testEmbedder.model])).toEqual([]);
  });

  it("fails when the search stops finding rules", async () => {
    // Every text gets the same numbers: everything matches everything.
    const useless: Embedder = { model: testEmbedder.model, embed: async (texts) => texts.map(() => new Array(1024).fill(1)) };
    const worse = regressions(score(await evaluate(questions, useless, POLICIES)), baseline[testEmbedder.model]);
    expect(worse).toEqual([expect.stringMatching(/^found dropped/), expect.stringMatching(/^abstained dropped/)]);
  });

  it("counts a right rule only in the top three and above the threshold", () => {
    const want = { document: "d", line: 9 };
    const hit = (line: number, similarity: number) => ({ document: "d", line, similarity });
    expect(passes(want, [hit(1, 0.9), hit(2, 0.8), hit(9, 0.7)], 0.5)).toBe(true);
    expect(passes(want, [hit(1, 0.9), hit(2, 0.8), hit(3, 0.75), hit(9, 0.7)], 0.5)).toBe(false);
    expect(passes(want, [hit(9, 0.4)], 0.5)).toBe(false);
    expect(passes("abstain", [hit(9, 0.4)], 0.5)).toBe(true);
    expect(passes("abstain", [hit(9, 0.6)], 0.5)).toBe(false);
  });

  it("refuses a model with no baseline, and a question that points at no rule", async () => {
    expect(regressions({ found: 10, abstained: 2 }, undefined)).toHaveLength(1);
    await expect(evaluate([{ company: "alice-shared", question: "x?", expect: { document: "discounts", line: 99 } }], testEmbedder, POLICIES)).rejects.toThrow(/no rule at discounts:99/);
  });
});
