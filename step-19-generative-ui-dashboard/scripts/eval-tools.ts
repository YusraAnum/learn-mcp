// Does the model choose the right tool? Two parts:
//   npm run evals              1. every prompt, choice only: nothing is run
//                              2. some read-only prompts, really run
//   npm run evals -- --choice  part 1 only
//   npm run evals -- --all     the 30 prompts of step 17, instead of the 20 for the dashboard
//
// Part 1 gives the Claude API our server's real tools/list and looks at the
// tool and arguments the model picks first. Part 2 attaches the server through
// the API's MCP connector, with only read tools switched on. The API shows no
// screens, so those are checked by hand (evals/manual-pass.md).
//
// It needs npm run login -- alice, and ANTHROPIC_API_KEY in the git-ignored
// .env.eval. The key isn't in .dev.vars, so the Worker can never read it.
// It costs money: the run prints how much. Results go to evals/results-api.md.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mcp, savedToken, SERVER } from "./mcp-client.ts";

const MODEL = "claude-opus-5-6";
// Dollars for a million tokens, December 2026: input, cache write, cache read, output.
const PRICE = { input: 4, write: 5, read: 0.2, output: 20 };
const AT_ONCE = 4;
const LIVE_PROMPTS = 6;
const EVALS = join(import.meta.dirname, "..", "evals");

export interface Choice {
  tool: string;
  args: Record<string, unknown>;
}
export interface Prompt {
  id: number;
  who: string;
  prompt: string;
  accept: Choice[] | "no tool";
  widget: string | null;
  readOnly: boolean;
}
export interface PromptSet {
  today: string;
  prompts: Prompt[];
}

/** Everything expected must be there. Text may be longer, a list may hold more, and extra fields are fine. */
export function matches(expected: unknown, actual: unknown): boolean {
  if (typeof expected === "string") return typeof actual === "string" && actual.toLowerCase().includes(expected.toLowerCase());
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.every((e) => actual.some((a) => matches(e, a)));
  if (expected !== null && typeof expected === "object") {
    return actual !== null && typeof actual === "object" && Object.entries(expected).every(([key, value]) => matches(value, (actual as Record<string, unknown>)[key]));
  }
  return expected === actual;
}

/** Judges the first tool the model chose. */
export function judge(accept: Prompt["accept"], chosen: Choice | null): { passed: boolean; why: string } {
  if (accept === "no tool") return chosen ? { passed: false, why: "used a tool, needed none" } : { passed: true, why: "" };
  if (!chosen) return { passed: false, why: "used no tool" };
  const sameTool = accept.filter((a) => a.tool === chosen.tool);
  if (sameTool.length === 0) return { passed: false, why: "wrong tool" };
  return sameTool.some((a) => matches(a.args, chosen.args)) ? { passed: true, why: "" } : { passed: false, why: "wrong arguments" };
}

interface Tool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
}
interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}
interface Block {
  type: string;
  name?: string;
  input?: Record<string, unknown>;
  is_error?: boolean;
}

let cost = 0;

async function ask(body: Record<string, unknown>, beta?: string): Promise<Block[]> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "anthropic-version": "2026-10-21",
        "x-api-key": process.env.ANTHROPIC_API_KEY ?? "",
        ...(beta && { "anthropic-beta": beta }),
      },
      body: JSON.stringify({ model: MODEL, max_tokens: 16_000, output_config: { effort: "medium" }, ...body }),
    });
    if ((response.status === 429 || response.status >= 500) && attempt < 4) {
      await new Promise((done) => setTimeout(done, Number(response.headers.get("retry-after") ?? 2 ** attempt) * 1000));
      continue;
    }
    const answer = (await response.json()) as { content: Block[]; stop_reason: string; usage: Usage; error?: { type: string; message: string } };
    if (!response.ok) throw new Error(`The Claude API answered ${response.status}: ${answer.error?.message ?? ""}`);
    const { usage: u } = answer;
    cost += (u.input_tokens * PRICE.input + (u.cache_creation_input_tokens ?? 0) * PRICE.write + (u.cache_read_input_tokens ?? 0) * PRICE.read + u.output_tokens * PRICE.output) / 1e6;
    // A refused or cut-off answer is not a choice. Stop, instead of scoring it.
    if (answer.stop_reason === "refusal" || answer.stop_reason === "max_tokens") throw new Error(`An answer ended with ${answer.stop_reason}.`);
    return answer.content;
  }
}

/** Runs the first alone, so that the rest find the tool list in the cache. */
async function inParallel<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = items.length > 0 ? [await work(items[0])] : [];
  for (let i = 1; i < items.length; i += AT_ONCE) results.push(...(await Promise.all(items.slice(i, i + AT_ONCE).map(work))));
  return results;
}

const row = (cells: (string | number)[]) => `| ${cells.map((c) => String(c).replaceAll("|", "\\|")).join(" | ")} |`;
const shown = (choice: Choice | null) => (choice ? `${choice.tool} \`${JSON.stringify(choice.args)}\`` : "no tool");

async function main(): Promise<void> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is missing. Put it in .env.eval (git ignores it). Without API credits, do the manual pass instead: evals/manual-pass.md.");
  const { prompts, today } = JSON.parse(await readFile(join(EVALS, process.argv.includes("--all") ? "prompts.json" : "dashboard-prompts.json"), "utf8")) as PromptSet;
  const token = await savedToken("alice");
  const { tools } = await mcp<{ tools: Tool[] }>(token, "tools/list");
  const { instructions = "" } = await mcp<{ instructions?: string }>(token, "server/discover");
  const system = `${instructions}\n\nToday is ${today}.`;

  const definitions = tools.map(({ name, description, inputSchema }, i) => ({
    name,
    description,
    input_schema: inputSchema,
    ...(i === tools.length - 1 && { cache_control: { type: "ephemeral" } }),
  }));
  const choices = await inParallel(prompts, async (p) => {
    const content = await ask({ system, tools: definitions, messages: [{ role: "user", content: p.prompt }] });
    const call = content.find((b) => b.type === "tool_use");
    const chosen = call ? { tool: call.name ?? "", args: call.input ?? {} } : null;
    return { ...p, chosen, ...judge(p.accept, chosen) };
  });
  const passed = choices.filter((c) => c.passed).length;
  const lines = [
    "# Automated eval, choice only",
    "",
    `${new Date().toISOString().slice(0, 10)}, ${MODEL}, ${tools.length} tools from ${SERVER}. **${passed} of ${choices.length} passed.** Nothing was run: this is the first tool the model chose.`,
    "",
    row(["#", "Prompt", "Chose", "Result"]),
    row(["---", "---", "---", "---"]),
    ...choices.map((c) => row([c.id, c.prompt, shown(c.chosen), c.passed ? "pass" : `**fail**: ${c.why}`])),
  ];

  if (!process.argv.includes("--choice")) {
    // Switched on by name, and only if the server itself says it only reads.
    const readTools = tools.filter((t) => t.annotations?.readOnlyHint === true);
    const live = await inParallel(prompts.filter((p) => p.readOnly).slice(0, LIVE_PROMPTS), async (p) => {
      const content = await ask(
        {
          system,
          messages: [{ role: "user", content: p.prompt }],
          mcp_servers: [{ type: "url", url: `${SERVER}/mcp`, name: "stockroom", authorization_token: token }],
          tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false }, configs: Object.fromEntries(readTools.map((t) => [t.name, { enabled: true }])) }],
        },
        "mcp-client-2025-11-20",
      );
      const call = content.find((b) => b.type === "mcp_tool_use");
      const chosen = call ? { tool: call.name ?? "", args: call.input ?? {} } : null;
      const failed = content.some((b) => b.type === "mcp_tool_result" && b.is_error);
      const verdict = judge(p.accept, chosen);
      return { ...p, chosen, passed: verdict.passed && !failed, why: verdict.why || (failed ? "the tool failed" : "") };
    });
    lines.push("", "## Really run, through the MCP connector", "", `Read tools only. **${live.filter((l) => l.passed).length} of ${live.length} passed.**`, "", row(["#", "Prompt", "Ran", "Result"]), row(["---", "---", "---", "---"]));
    lines.push(...live.map((l) => row([l.id, l.prompt, shown(l.chosen), l.passed ? "pass" : `**fail**: ${l.why}`])));
  }
  await writeFile(join(EVALS, "results-api.md"), `${lines.join("\n")}\n\nCost of this run: $${cost.toFixed(2)}.\n`);
  console.log(`${passed} of ${choices.length} choices passed. Cost: $${cost.toFixed(2)}. See evals/results-api.md.`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
