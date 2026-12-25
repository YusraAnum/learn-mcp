// Runs before every test file: creates Better Auth's tables in the test D1
// database from the same migrations/ files we apply to the real one.
import { applyD1Migrations, env } from "cloudflare:test";

const testEnv = env as unknown as { AUTH_DB: D1Database; TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
await applyD1Migrations(testEnv.AUTH_DB, testEnv.TEST_MIGRATIONS);
