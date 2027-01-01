// The parts every screen is built from are checked here as screens are added.
// For now no tool has one, and the server must not claim otherwise.
import { expect, it } from "vitest";
import { rpc, signUpAndConnect } from "./helpers/mcp-client";

it("every tool that names a screen names one that exists", async () => {
  const { token } = await signUpAndConnect();
  const { tools } = await rpc(token, "tools/list");
  for (const tool of tools as { name: string; _meta?: { ui?: { resourceUri?: string } } }[]) {
    const uri = tool._meta?.ui?.resourceUri;
    if (uri) expect((await rpc(token, "resources/read", { uri })).contents, tool.name).toHaveLength(1);
  }
});
