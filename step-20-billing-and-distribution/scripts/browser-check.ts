// Level 3 of verification: the widgets in a real browser, with the deployed
// server's own HTML and data.
//   npm run login -- alice, npm run login -- bob, then npm run browser
//
// It opens every case of verification/oracle.md that has a widget and looks for
// the oracle's answer in what the widget shows. Then it tries what no figure
// proves: the next page, the dark theme and the order form (it saves nothing:
// the sign-in is read only). It uses the Chrome that is already installed.
// Writes a screenshot of each to verification/browser/, and results.md there.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Frame, type Page } from "playwright";
import { createServer } from "vite";
import { readCases, type Case } from "./compare-oracle.ts";
import { callTool, mcp, savedToken, SERVER } from "./mcp-client.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "verification", "browser");
const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Where the widget shows a value, and how it writes it. */
export function shownAs({ tool, path, expected }: Case): { where: string; text: string } | null {
  const amount = Number(expected.replaceAll(",", ""));
  if (tool === "list_orders" && path === "totalMatching") return amount === 0 ? { where: ".widget", text: "No orders match." } : { where: ".footer [role=status]", text: ` of ${amount} matching orders` };
  if (tool !== "get_sales_summary") return null;
  if (path === "grandTotal.revenue") return { where: ".readout strong", text: money.format(amount) };
  if (path === "grandTotal.units") return { where: ".readout", text: ` · ${amount.toLocaleString("en-US")} units` };
  if (path === "groups.0.label") return { where: ".bar >> nth=0", text: expected };
  return null;
}

async function main(): Promise<void> {
  const cases = readCases(await readFile(join(ROOT, "verification", "oracle.md"), "utf8"));
  const [alice, bob] = await Promise.all([savedToken("alice"), savedToken("bob")]);
  const tokens: Record<string, string> = { alice, bob };
  const { tools } = await mcp<{ tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] }>(alice, "tools/list");
  await mkdir(OUT, { recursive: true });

  const site = await createServer({ configFile: false, root: join(ROOT, "widgets", "preview"), logLevel: "error", server: { port: 5180, strictPort: true } });
  await site.listen();
  const browser = await chromium.launch({ channel: "chrome" });
  const rows: string[] = [];
  let failed = 0;

  async function check(name: string, who: string, tool: string, args: Record<string, unknown>, look: (widget: Frame, page: Page) => Promise<{ ok: boolean; saw: string }>, theme = "light"): Promise<void> {
    const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
    const problems: string[] = [];
    page.on("console", (message) => message.type() === "error" && problems.push(`${message.text()} ${message.location().url}`.trim()));
    page.on("pageerror", (error) => problems.push(error.message));
    let seen: { ok: boolean; saw: string };
    try {
      const uri = tools.find((t) => t.name === tool)?._meta?.ui?.resourceUri;
      if (!uri) throw new Error(`${tool} has no widget`);
      const [{ contents }, result] = await Promise.all([mcp<{ contents: { text: string }[] }>(tokens[who], "resources/read", { uri }), callTool(tokens[who], tool, args)]);
      await page.exposeFunction("firstAnswer", () => ({ html: contents[0].text, input: args, result }));
      await page.exposeFunction("callServer", (called: string, given: Record<string, unknown>) => callTool(tokens[who], called, given));
      await page.goto(`http://localhost:5180/live.html?theme=${theme}`);
      const widget = await (await page.waitForSelector("#frame")).contentFrame();
      if (!widget) throw new Error("the widget's frame didn't open");
      // The widget shows "Loading" as a status until the answer arrives.
      await widget.waitForFunction(() => document.querySelector(".widget") && !document.querySelector("p.widget[role=status]"), undefined, { timeout: 15_000 });
      seen = await look(widget, page);
    } catch (error) {
      seen = { ok: false, saw: error instanceof Error ? error.message.split("\n")[0] : "failed" };
    }
    await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
    await page.close();
    const ok = seen.ok && problems.length === 0;
    if (!ok) failed++;
    rows.push(`| ${name} | ${who} | \`${tool}\` | ${seen.saw.replace(/\s+/g, " ").replaceAll("|", "\\|")} | ${problems.join("; ").replaceAll("|", "\\|") || "none"} | ${ok ? "pass" : "**FAIL**"} |`);
  }

  try {
    for (const c of cases) {
      const wanted = shownAs(c);
      if (!wanted) continue;
      await check(`case-${c.id}`, c.who, c.tool, c.args, async (widget) => {
        const saw = await widget.locator(wanted.where).innerText();
        const text = saw.replace(/\s+/g, " ");
        // A top name must be the bar's whole name, not a part of a longer one.
        const ok = c.path === "groups.0.label" ? saw.split("\n")[0].trim() === wanted.text : text === wanted.text || (c.path !== "grandTotal.revenue" && text.includes(wanted.text));
        return { ok, saw };
      });
    }

    await check("next-page", "alice", "list_orders", { limit: 5 }, async (widget) => {
      const first = await widget.locator("tbody tr td:first-child").allInnerTexts();
      await widget.getByRole("button", { name: "Next" }).click();
      await widget.getByRole("button", { name: "Previous" }).and(widget.locator(":enabled")).waitFor();
      const second = await widget.locator("tbody tr td:first-child").allInnerTexts();
      return { ok: first.length === 5 && second.length === 5 && !second.some((n) => first.includes(n)), saw: `page 1: ${first.join(", ")}; page 2: ${second.join(", ")}` };
    });
    await check("dark-theme", "bob", "get_sales_summary", { groupBy: "month" }, async (widget) => {
      const colour = await widget.locator("h1").evaluate((h) => getComputedStyle(h).color);
      const [r, g, b] = (colour.match(/[\d.]+/g) ?? []).map(Number);
      return { ok: Math.min(r, g, b) > 150, saw: `${await widget.locator(".column").count()} months, heading colour ${colour}` };
    }, "dark");
    await check("order-form", "alice", "open_order_form", { customerEmail: "orders@greenleafcafe.example" }, async (widget) => {
      const email = await widget.locator("input").first().inputValue();
      return { ok: email === "orders@greenleafcafe.example" && (await widget.getByRole("button", { name: "Save order" }).isEnabled()), saw: `form open, customer ${email}, nothing saved` };
    });
  } finally {
    await browser.close();
    await site.close();
  }

  const report = ["# Widgets in a real browser", "", `${new Date().toISOString().slice(0, 16)}Z, ${SERVER}, Chrome driven by Playwright. **${rows.length - failed} of ${rows.length} pass.**`, "", "| Check | User | Tool | What the widget showed | Console errors | Result |", "| --- | --- | --- | --- | --- | --- |", ...rows, ""].join("\n");
  await writeFile(join(OUT, "results.md"), report);
  console.log(report);
  if (failed > 0) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
