import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { testDatabaseUrl } from "./test/test-database.ts";

// The auth migrations, read in Node and handed to the tests, which apply them
// to the test D1 database (test/apply-migrations.ts).
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  environments: {
    ssr: {
      resolve: {
        // pg loads pg-cloudflare (its socket for Workers) with require(),
        // and pg-cloudflare serves its Workers build only under the
        // "workerd" export condition. The test runtime resolves that
        // require() in Vite's ssr environment, whose conditions don't
        // include workerd by default: without this line the tests get
        // pg-cloudflare's empty Node stub. cf deploy already builds with
        // the workerd condition, so this is for tests only.
        conditions: ["workerd", "worker", "module", "browser"],
      },
    },
  },
  test: {
    // Once for the whole run: start the test Postgres and apply db/migrations/.
    globalSetup: ["./test/global-setup.ts"],
    projects: [
      {
        // Tests of the Worker, run inside the Workers runtime.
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
                // The Postgres this run owns (test/test-database.ts), never a real branch.
                DATABASE_URL: testDatabaseUrl(),
                TEST_MIGRATIONS: migrations,
              },
            },
          }),
        ],
        test: {
          name: "worker",
          include: ["test/**/*.test.ts"],
          exclude: ["test/node/**"],
          globals: true,
          setupFiles: ["./test/apply-migrations.ts"],
        },
      },
      {
        // Tests of the Node scripts (the migration runner), run in Node.
        test: {
          name: "node",
          include: ["test/node/**/*.test.ts"],
          environment: "node",
        },
      },
    ],
  },
});
