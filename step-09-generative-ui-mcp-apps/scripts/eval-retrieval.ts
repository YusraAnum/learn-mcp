// Measures retrieval with the fixed questions in evals/retrieval.json:
//   npm run eval:retrieval         the real model (needs .env.ai)
//   npm run eval:retrieval:test    the test embedder, as CI runs it
//
// Two numbers: how many answerable questions had the right rule in the top
// three, and how many others the search abstained on. It fails if either is
// below the baseline recorded for the model in that file.
//
// It reads the policy files and compares in memory, so it needs no database.
// The SQL ranks the same way: test/search/tools.test.ts puts the same
// questions through the real tool.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { embed, type Embedder } from "../src/search/embedder.ts";
import { testEmbedder } from "../src/search/test-embedder.ts";
import { minSimilarity } from "../src/search/threshold.ts";
import { chooseEmbedder, readPolicies } from "./embed.ts";

const TOP = 3;

export interface Question {
  company: string;
  question: string;
  expect: { document: string; line: number } | "abstain";
}
export interface Score {
  found: number;
  abstained: number;
}
export interface QuestionSet {
  baseline: Record<string, Score>;
  questions: Question[];
}
export interface Hit {
  document: string;
  line: number;
  similarity: number;
}
export interface Result extends Question {
  /** Every rule of the company, nearest first, before the threshold. */
  ranked: Hit[];
  passed: boolean;
}

/** 1 minus pgvector's <=>: 1 is the same direction, 0 is unrelated. */
export function cosine(a: number[], b: number[]): number {
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return dot / Math.sqrt(aa * bb);
}

export function passes(expect: Question["expect"], ranked: Hit[], threshold: number): boolean {
  const returned = ranked.slice(0, TOP).filter((h) => h.similarity >= threshold);
  if (expect === "abstain") return returned.length === 0;
  return returned.some((h) => h.document === expect.document && h.line === expect.line);
}

export async function evaluate(questions: Question[], embedder: Embedder, policiesFolder: string): Promise<Result[]> {
  const threshold = minSimilarity(embedder.model);
  const rules = new Map<string, (Omit<Hit, "similarity"> & { embedding: number[] })[]>();
  for (const company of new Set(questions.map((q) => q.company))) {
    const own = (await readPolicies(join(policiesFolder, company))).flatMap((p) => p.passages.map((r) => ({ document: p.documentId, line: r.line, content: r.content })));
    const vectors = await embed(embedder, own.map((r) => r.content));
    rules.set(company, own.map(({ document, line }, i) => ({ document, line, embedding: vectors[i] })));
  }
  const asked = await embed(embedder, questions.map((q) => q.question));
  return questions.map((q, i) => {
    const own = rules.get(q.company)!;
    // A mistyped line would otherwise look like a search that got worse.
    const { expect } = q;
    if (expect !== "abstain" && !own.some((r) => r.document === expect.document && r.line === expect.line)) {
      throw new Error(`${q.company} has no rule at ${expect.document}:${expect.line}. Fix evals/retrieval.json.`);
    }
    const ranked = own
      .map(({ document, line, embedding }) => ({ document, line, similarity: cosine(asked[i], embedding) }))
      .sort((a, b) => b.similarity - a.similarity);
    return { ...q, ranked, passed: passes(expect, ranked, threshold) };
  });
}

export function score(results: Result[]): Score {
  return {
    found: results.filter((r) => r.passed && r.expect !== "abstain").length,
    abstained: results.filter((r) => r.passed && r.expect === "abstain").length,
  };
}

/** What got worse, in words; empty when nothing did. A model with no baseline fails too. */
export function regressions(now: Score, baseline: Score | undefined): string[] {
  if (!baseline) return ["No baseline is recorded for this model in evals/retrieval.json."];
  return (["found", "abstained"] as const)
    .filter((key) => now[key] < baseline[key])
    .map((key) => `${key} dropped from ${baseline[key]} to ${now[key]}.`);
}

async function main(): Promise<void> {
  const root = join(import.meta.dirname, "..");
  const set = JSON.parse(await readFile(join(root, "evals", "retrieval.json"), "utf8")) as QuestionSet;
  // A flag, because EMBEDDER=test in a script line would not work in PowerShell.
  const embedder = process.argv.includes("--test-embedder") ? testEmbedder : chooseEmbedder(process.env);
  const results = await evaluate(set.questions, embedder, join(root, "policies"));
  console.log(`Model: ${embedder.model}   threshold: ${minSimilarity(embedder.model)}\n`);
  for (const r of results) {
    const { expect } = r;
    const want = expect === "abstain" ? "abstain" : `${expect.document}:${expect.line}`;
    const place = expect === "abstain" ? -1 : r.ranked.findIndex((h) => h.document === expect.document && h.line === expect.line);
    const right = place < 0 ? "" : `, right rule is number ${place + 1} at ${r.ranked[place].similarity.toFixed(3)}`;
    const [top] = r.ranked;
    console.log(`${r.passed ? "PASS" : "FAIL"}  ${r.company}: ${r.question}\n      want ${want}; nearest ${top.document}:${top.line} at ${top.similarity.toFixed(3)}${right}`);
  }
  const now = score(results);
  const answerable = results.filter((r) => r.expect !== "abstain").length;
  console.log(`\nFound in the top three: ${now.found}/${answerable}\nAbstained correctly:    ${now.abstained}/${results.length - answerable}`);
  const worse = regressions(now, set.baseline[embedder.model]);
  for (const line of worse) console.error(line);
  if (worse.length) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
