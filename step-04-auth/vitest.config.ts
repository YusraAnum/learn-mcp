import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

export default defineConfig({
  plugins: [
    // config: true reads cloudflare.config.ts, so tests run with the same
    // bindings (the NOTES KV namespace) as the deployed Worker.
    cloudflareTest({
      main: "src/index.ts",
      config: true,
    }),
  ],
  test: {
    globals: true,
  },
});
