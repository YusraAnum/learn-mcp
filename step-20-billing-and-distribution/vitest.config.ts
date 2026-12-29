import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { DEDICATED_DB, connectorUrl, ownerUrl, superuserUrl } from "./test/test-database.ts";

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
          // bindings (AUTH_DB, BETTER_AUTH_URL, HYPERDRIVE) as the deployed Worker.
          cloudflareTest({
            main: "src/index.ts",
            config: true,
            // No test may reach a real Cloudflare service, so CI needs no login.
            remoteBindings: false,
            miniflare: {
              bindings: {
                // The test embedder instead of Workers AI: no network.
                EMBEDDER: "test",
                // Tests sign in against localhost, like cf dev, not the deployed URL.
                BETTER_AUTH_URL: "http://localhost:8787",
                // A fixed test-only secret, so tests don't need a .dev.vars file.
                BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
                CONFIRMATION_KEY: "test-only-confirmation-key-not-used-anywhere-else-01",
                // No test reaches Stripe: test/helpers/stripe.ts answers instead.
                STRIPE_SECRET_KEY: "sk_test_not_a_real_key",
                STRIPE_WEBHOOK_SECRET: "whsec_test_only_not_a_real_secret",
                // Test-only: the owner (seeds test data, like npm run db:seed) and
                // the superuser (the query check runs tool SQL with RLS bypassed).
                // The Worker's own code never reads these: it only has HYPERDRIVE.
                TEST_OWNER_URL: ownerUrl(),
                TEST_SUPERUSER_URL: superuserUrl(),
                TEST_DEDICATED_OWNER_URL: ownerUrl(DEDICATED_DB),
                TEST_MIGRATIONS: migrations,
              },
              // The Worker reaches the test Postgres as the connector, through
              // the same HYPERDRIVE binding it uses in production. It is a local
              // connection string, so there is no pooling or caching, as in cf dev.
              // One test user makes more calls a minute than a person would. The
              // limit itself is tested with this number; the real one, 120, is in
              // cloudflare.config.ts and checked in test/node/architecture.test.ts.
              ratelimits: { REQUEST_LIMIT: { namespace_id: "1601", simple: { limit: 1_000, period: 60 } } },
              hyperdrives: { HYPERDRIVE: connectorUrl(), HYPERDRIVE_ENTERPRISE: connectorUrl(DEDICATED_DB) },
            },
          }),
        ],
        test: {
          name: "worker",
          include: ["test/**/*.test.ts"],
          exclude: ["test/node/**"],
          globals: true,
          // Signing in and each tool call open real connections, so a busy
          // machine can need more than Vitest's default of 5 seconds.
          testTimeout: 30_000,
          hookTimeout: 30_000, // the same for beforeAll, which signs up and seeds companies (default 10 seconds)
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
