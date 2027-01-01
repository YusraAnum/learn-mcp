// Two companies against the live server, before each production release:
//   npm run login -- alice, npm run login -- bob, then npm run tenants
//
// The cross-tenant suite in test/tenancy/ runs on a test database. This asks the
// deployed server itself, with its real databases, whether each user gets only
// their own company. It reads only.
import { callTool, savedToken, SERVER, type ToolAnswer } from "./mcp-client.ts";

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

// Who each one is, and in which company: their own user ID is in it, never the other's.
// The extra field asks for the other company by its ID, and must change nothing.
// An error stops this script: a server that is down has proved nothing.
const [userA, userB] = [a, b].map((x) => String(x.structuredContent?.userId ?? ""));
for (const [who, token, otherOrg, own, foreign] of [["Alice", alice, orgB, userA, userB], ["Bob", bob, orgA, userB, userA]] as const) {
  for (const args of [{}, { orgId: otherOrg }]) {
    const answer = await callTool(token, "whoami", args);
    if (answer.isError) throw new Error(`${who} got an error: ${answer.content[0]?.text ?? ""}`);
    check(`${who} sees only their own company${"orgId" in args ? ", even when asking for the other" : ""}`, text(answer).includes(own) && !text(answer).includes(foreign));
  }
}

console.log(`${SERVER}: ${failed ? `${failed} failed` : "all passed"}`);
if (failed) process.exitCode = 1;
