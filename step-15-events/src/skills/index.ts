// The skills this server offers (Skills over MCP). The SDK's extension answers
// skills/list, skills/get and the resources/read of skill:// files, and works
// out the digests a client checks before it asks the user to approve a skill.
// What stays ours is which skills THIS caller may see, and who may cache them.
//
// - monthly-sales-review: one file for everyone, with no company's data in it.
// - sales-event-response: what to do when an event arrives. Also one file for everyone.
// - company-playbook: built for the caller's company. Its address is the same
//   for every company and names none, so there is no other address to guess.
import { SkillsExtension, skillEntry, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import type { McpServer } from "@modelcontextprotocol/server";
import { forTenant } from "../db";
import type { TenantContext } from "../tenant/context";
import { readPlaybook } from "../tools/playbook";
import { companyPlaybookMarkdown } from "./company-playbook";
import monthlySalesReview from "./monthly-sales-review/SKILL.md?raw";
import salesEventResponse from "./sales-event-response/SKILL.md?raw";

const REVIEW = "stockroom/monthly-sales-review";
const EVENTS = "stockroom/sales-event-response";
const PLAYBOOK = "stockroom/company-playbook";
const uriOf = (path: string) => `skill://${path}/SKILL.md`;

/** Registers the caller's skills on this request's server. */
export function registerSkills(server: McpServer, tenant: TenantContext, logError: (error: unknown) => void): void {
  /** The text of one SKILL.md as this caller may see it, or undefined if it isn't served to them. */
  async function load(uri: string): Promise<string | undefined> {
    // A Windows checkout may hold \r\n; the digest must not depend on that.
    if (uri === uriOf(REVIEW)) return monthlySalesReview.replaceAll("\r\n", "\n");
    if (uri === uriOf(EVENTS)) return salesEventResponse.replaceAll("\r\n", "\n");
    if (uri !== uriOf(PLAYBOOK)) return undefined;
    try {
      const playbook = await forTenant(tenant, (db) => readPlaybook(db, tenant.orgId));
      return playbook ? companyPlaybookMarkdown(playbook) : undefined;
    } catch (error) {
      // Say it failed instead of leaving the skill out, which would look as if
      // the company had none. The details go to the log, never to the client.
      logError(error);
      throw new Error("Stockroom couldn't load your company's playbook just now. Please try again in a moment.");
    }
  }

  async function entry(path: string) {
    const text = await load(uriOf(path));
    return text === undefined ? undefined : skillEntry(path, { "SKILL.md": text });
  }

  const source: SkillSource = {
    list: async () => ({ skills: (await Promise.all([REVIEW, EVENTS, PLAYBOOK].map(entry))).filter((skill) => skill !== undefined) }),
    get: async (uri) => {
      const path = [REVIEW, EVENTS, PLAYBOOK].find((p) => uriOf(p) === uri);
      return path === undefined ? undefined : entry(path);
    },
    read: async (uri) => {
      const text = await load(uri);
      return text === undefined ? undefined : { text, mimeType: "text/markdown" };
    },
  };

  // "private": these answers depend on who asks, so a shared cache must not keep
  // them. ttlMs 0: a changed playbook, or a removed member, counts on the next call.
  new SkillsExtension({ source, cacheHint: { ttlMs: 0, cacheScope: "private" }, strict: true }).attach(server);
}
