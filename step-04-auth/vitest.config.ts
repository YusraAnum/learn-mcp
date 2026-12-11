import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

// The auth migrations, read in Node and handed to the tests, which apply them
// to the test D1 database (test/apply-migrations.ts).
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    // config: true reads cloudflare.config.ts, so tests run with the same
    // bindings (NOTES, AUTH_DB, BETTER_AUTH_URL) as the deployed Worker.
    cloudflareTest({
      main: "src/index.ts",
      config: true,
      miniflare: {
        bindings: {
          // Tests sign in against localhost, like cf dev, not the deployed URL.
          BETTER_AUTH_URL: "http://localhost:8787",
          // A fixed test-only secret, so tests don't need a .dev.vars file.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
  test: {
    globals: true,
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
