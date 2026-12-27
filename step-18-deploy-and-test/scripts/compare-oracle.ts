// Compares the live server's answers with the answers worked out by hand in
// verification/oracle.md:
//   npm run login -- alice, npm run login -- bob, then npm run oracle
//   npm run oracle -- wrong-on-purpose.md   must fail: it proves the comparison can
//
// Each row of the table there names a test user, a tool call and one value in
// its structured result. This script only calls and compares. It never works
// out an answer, and it refuses to start while one is still missing.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { callTool, savedToken, SERVER } from "./mcp-client.ts";

const FOLDER = join(import.meta.dirname, "..", "verification");

export interface Case {
  id: string;
  who: string;
  question: string;
  tool: string;
  args: Record<string, unknown>;
  /** Where to look: groups.0.label, grandTotal.revenue, orders.length */
  path: string;
  expected: string;
}

/** Reads the rows whose first cell is a number: | # | User | Question | Call | Look at | Oracle answer | How | */
export function readCases(markdown: string): Case[] {
  const cases: Case[] = [];
  for (const line of markdown.split("\n")) {
    const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    if (!/^\d+$/.test(cells[0] ?? "")) continue;
    const [id, who, question, call, path, expected, how] = cells;
    const parsed = /^`?(\w+)\s*(\{.*\})`?$/.exec(call ?? "");
    if (!parsed) throw new Error(`Case ${id}: the call should look like list_orders {"limit": 1}`);
    if (!expected || !how) throw new Error(`Case ${id}: the oracle answer, or how you got it, is still empty.`);
    cases.push({ id, who: who.toLowerCase(), question, tool: parsed[1], args: JSON.parse(parsed[2]) as Record<string, unknown>, path: path.replaceAll("`", ""), expected });
  }
  if (cases.length === 0) throw new Error("verification/oracle.md has no cases.");
  return cases;
}

export function valueAt(result: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (value === null || value === undefined ? undefined : (value as Record<string, unknown>)[key]), result);
}

/** Numbers must be equal to the cent, text letter for letter. Something missing never matches. */
export function sameValue(expected: string, actual: unknown): boolean {
  if (typeof actual === "number") {
    const wanted = expected.replaceAll(",", "");
    return /^-?\d+(\.\d+)?$/.test(wanted) && Math.round(Number(wanted) * 100) === Math.round(actual * 100);
  }
  return typeof actual === "string" && actual === expected;
}

async function main(): Promise<void> {
  const file = process.argv[2] === "wrong-on-purpose.md" ? "wrong-on-purpose.md" : "oracle.md";
  const cases = readCases(await readFile(join(FOLDER, file), "utf8"));
  const tokens = Object.fromEntries(await Promise.all([...new Set(cases.map((c) => c.who))].map(async (who) => [who, await savedToken(who)] as const)));
  const rows: string[] = [];
  let matched = 0;
  for (const c of cases) {
    const answer = await callTool(tokens[c.who], c.tool, c.args);
    const actual = answer.isError ? `error: ${answer.content[0]?.text}` : valueAt(answer.structuredContent, c.path);
    const same = !answer.isError && sameValue(c.expected, actual);
    if (same) matched++;
    rows.push(`| ${c.id} | ${c.who} | ${c.question} | ${c.expected} | ${String(actual).replaceAll("|", "\\|")} | ${same ? "match" : "**MISMATCH**"} |`);
  }
  const report = ["# Oracle comparison", "", `${new Date().toISOString().slice(0, 16)}Z, ${SERVER}. **${matched} of ${cases.length} match.**`, "", "| # | User | Question | Oracle | Server | Result |", "| --- | --- | --- | --- | --- | --- |", ...rows, ""].join("\n");
  await writeFile(join(FOLDER, file === "oracle.md" ? "comparison.md" : "wrong-on-purpose-result.md"), report);
  console.log(report);
  if (matched < cases.length) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
