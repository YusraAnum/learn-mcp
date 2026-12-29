// The eval's expectations against the server's real tools/list. A renamed tool or
// argument would otherwise make a prompt impossible to pass, and look like a
// confused model.
import { expect, it } from "vitest";
import dashboard from "../../evals/dashboard-prompts.json";
import set from "../../evals/prompts.json";
import type { PromptSet } from "../../scripts/eval-tools";
import { rpc, signUpAndConnect } from "../helpers/mcp-client";

it.each([["prompts.json", set], ["dashboard-prompts.json", dashboard]])("%s expects only tools, arguments and screens that exist", async (_, prompts) => {
  const { tools } = await rpc((await signUpAndConnect()).token, "tools/list");
  const byName = new Map<string, any>(tools.map((t: { name: string }) => [t.name, t])); // any: the raw JSON of tools/list
  for (const { id, accept, widget, readOnly } of (prompts as unknown as PromptSet).prompts) {
    if (accept === "no tool") continue;
    for (const { tool, args } of accept) {
      const real = byName.get(tool);
      expect(real, `prompt ${id}: ${tool}`).toBeDefined();
      for (const name of Object.keys(args)) expect(Object.keys(real.inputSchema.properties ?? {}), `prompt ${id}: ${tool}`).toContain(name);
      if (readOnly) expect(real.annotations.readOnlyHint, `prompt ${id} is run for real`).toBe(true);
    }
    const screen = byName.get(accept[0].tool)._meta?.ui?.resourceUri;
    if (widget) expect(screen, `prompt ${id}`).toContain(`/${widget}-v`);
    else expect(screen, `prompt ${id} shows a screen`).toBeUndefined();
  }
});
