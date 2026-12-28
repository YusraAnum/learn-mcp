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
for (const [who, token, other, own, foreign] of [["Alice", alice, orgB, "up to 15%", "no more than 10%"], ["Bob", bob, orgA, "no more than 10%", "up to 15%"]] as const) {
  // The extra field is dropped, so the answer is the user's own rule. An error
  // stops this script: a server that is down has proved nothing.
  const asked = text(await callTool(token, "search_sales_policy", { question: QUESTION, orgId: other }));
  check(`${who} can't ask for the other company by its ID`, asked.includes(own) && !asked.includes(foreign));
}

// Both companies start from the same sample orders, so an order can't be
// recognised as the other's. But one company's rows added to the other's would
// change this count, which was worked out by hand (verification/oracle.md).
const orders = await Promise.all([alice, bob].map((t) => callTool(t, "list_orders", { product: "Green Tea", from: "2026-04-01", to: "2026-04-30" })));
check("each user's orders are counted once: 2, not 4", orders.every((answer) => answer.structuredContent?.totalMatching === 2));

console.log(`${SERVER}: ${failed ? `${failed} failed` : "all passed"}`);
if (failed) process.exitCode = 1;
