// The eval gate for a release without API credits. evals/tools-tested.json holds
// a fingerprint of each tool as it was at the end of the manual eval pass in
// Claude and ChatGPT (step 17, evals/manual-pass.md there). A model chooses by name,
// description and input, so if one of them changes, that pass proves nothing
// about the new version. This test then fails, and with it the release.
//
// After a new manual pass: put the new fingerprints, printed below, in the file.
// Never do it to make the test green.
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import tested from "../../evals/tools-tested.json";
import { rpc, signUpAndConnect } from "../helpers/mcp-client";

async function fingerprint(tool: Record<string, unknown>): Promise<string> {
  const { name, title, description, inputSchema, annotations } = tool;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({ name, title, description, inputSchema, annotations })));
  return [...new Uint8Array(hash)].slice(0, 8).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

it("offers the same tools that the manual eval pass tested", async () => {
  expect(env.EMBEDDER).toBe("test"); // the tools come from this code, not from a deployed server
  const { tools } = await rpc((await signUpAndConnect()).token, "tools/list");
  const now = Object.fromEntries(await Promise.all(tools.map(async (t: Record<string, unknown>) => [t.name, await fingerprint(t)])));
  expect(now, "A tool changed since the manual eval pass. Do the pass again before a release").toEqual(tested);
});
