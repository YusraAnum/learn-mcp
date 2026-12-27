// Two companies against the live server, before each production release:
//   npm run login -- alice, npm run login -- bob, then npm run tenants
//
// The cross-tenant suite in test/tenancy/ runs on a test database. This asks the
// deployed server itself, with its real databases, whether each user gets only
// their own company. It reads only.
import { callTool, savedToken, SERVER, type ToolAnswer } from "./mcp-client.ts";

const QUESTION = "What discount may a new customer get on a first purchase?";
const text = (answer: ToolAnswer): string => JSON.stringify([answer.content, answer.structuredContent]);

const [alice, bob] = await Promise.all([savedToken("alice"), savedToken("bob")]);
let failed = 0;
function check(what: string, ok: boolean): void {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failed++;
}

const [a, b] = await Promise.all([callTool(alice, "whoami"), callTool(bob, "whoami")]);
const [orgA, orgB] = [a, b].map((x) => String(x.structuredContent?.orgId ?? ""));
check("the two users are in two companies", orgA !== "" && orgB !== "" && orgA !== orgB);

const [policyA, policyB] = (await Promise.all([alice, bob].map((t) => callTool(t, "search_sales_policy", { question: QUESTION })))).map(text);
check("Alice gets Alice's rule, and nothing of Bob's", policyA.includes("up to 15%") && !policyA.includes("no more than 10%"));
check("Bob gets Bob's rule, and nothing of Alice's", policyB.includes("no more than 10%") && !policyB.includes("up to 15%"));

// Asking for the other company by its ID must change nothing.
for (const [who, token, other, foreign] of [["Alice", alice, orgB, "no more than 10%"], ["Bob", bob, orgA, "up to 15%"]] as const) {
  const asked = await callTool(token, "search_sales_policy", { question: QUESTION, orgId: other }).then(text, () => "refused");
  check(`${who} can't ask for the other company by its ID`, !asked.includes(foreign));
}

const lists = await Promise.all([alice, bob].flatMap((t) => ["get_company_settings", "list_orders", "get_sales_summary"].map((tool) => callTool(t, tool, tool === "get_sales_summary" ? { groupBy: "month" } : {}))));
check("no other answer names the other company", lists.every((answer, i) => !answer.isError && !text(answer).includes(i < 3 ? orgB : orgA)));

console.log(`${SERVER}: ${failed ? `${failed} failed` : "all passed"}`);
if (failed) process.exitCode = 1;
