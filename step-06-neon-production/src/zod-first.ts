// Must be the FIRST import in src/index.ts. Do not move it down.
//
// Why: this step is bundled by Wrangler (esbuild). Because Better Auth loads
// some of its code lazily, esbuild also wraps Zod in a function that only runs
// when a module that needs it starts. The MCP SDK uses Zod as soon as it loads
// (it builds z.lazy() schemas at the top of its files), but esbuild doesn't
// make it run that function first. So the Worker crashed at startup with
// "ZodLazy is not a constructor": Zod's classes didn't exist yet.
// There is only one copy of Zod; it was simply set up too late.
//
// Importing Zod here, first, makes the bundle set Zod up before any other
// module runs. The check below is a real side effect, so the bundler can't
// drop this file as unused.
import * as z from "zod";

if (typeof z.lazy !== "function") {
  throw new Error("Zod failed to load before the MCP SDK");
}
