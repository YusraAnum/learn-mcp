import { bindings, defineConfig, exports } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

// A function, so the config can depend on the mode. This step builds with
// Cloudflare's Vite plugin (vite.config.ts): cf dev runs in "development"
// mode and gets localhost, and npm run deploy runs cf deploy --mode production
// (stated explicitly, so the URL never depends on a default). Tests run in
// "test" mode and set their own value in vitest.config.ts.
export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-08",
		compatibilityDate: "2026-12-17", // newest date the installed local runtime supports; today (2026-12-25) fails
		entrypoint: "src/index.ts",
		// Hashes passwords outside the Worker's 10 ms of CPU
		// (src/auth/password-hasher.ts). It stores nothing; "sqlite" is the
		// only kind the free plan has.
		exports: {
			PasswordHasher: exports.durableObject({ storage: "sqlite" }),
		},
		// Workers Logs: one entry per request, with its outcome and CPU time.
		// Bodies are never recorded and token headers are redacted. Query
		// strings are dropped too, because the sign-in pages carry a signed one.
		observability: {
			redactQueryString: true,
			logs: { enabled: true, invocationLogs: true },
		},
		env: {
			// Better Auth's database: users, sessions, OAuth clients and
			// company memberships. Auth data only; business data goes to Neon from step 5.
			AUTH_DB: bindings.d1({
				id: "a8a3183e-48bb-44e3-9a97-15931989cae0",
				name: "learn-mcp-step-08-auth",
			}),
			// The public origin Better Auth issues tokens for. Tokens are bound
			// to this origin's /mcp, so it must be the URL clients connect to:
			// the workers.dev URL in production mode, localhost otherwise. (The
			// tests set their own value in vitest.config.ts.)
			BETTER_AUTH_URL: bindings.text(
				mode === "production"
					? "https://learn-mcp-step-08.yusra-mcp-2026.workers.dev"
					: "http://localhost:8787",
			),
			// Signs sessions and the OAuth query. .dev.vars locally; set with
			// cf workers secrets update BETTER_AUTH_SECRET when deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Neon, the business database (auth stays in D1), reached through
			// Hyperdrive, which keeps a warm pool of connections near the
			// database so each tool call skips the TCP + TLS + auth handshake.
			// The config (created by hand: docs/cloudflare-cli-with-your-agent.md)
			// points at the step-08 branch's DIRECT host as stockroom_connector,
			// with query caching OFF. No connection string or password lives in
			// this file:
			// - deployed: the password is stored in the Hyperdrive config itself;
			// - cf dev: CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
			//   in the git-ignored .env (the dev branch, as the connector);
			// - tests: vitest.config.ts points it at the test Postgres.
			HYPERDRIVE: bindings.hyperdrive({
				// The learn-mcp-step-08 config.
				id: "1edee5648d3b4e9394ec1f12d06376a2",
			}),
			// The enterprise company's own database, through its own Hyperdrive
			// config (also with query caching OFF). The tenants table names this
			// binding; src/db.ts picks it. One binding per dedicated company.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				// The learn-mcp-step-08-enterprise config.
				id: "1466e9aea9914c3bb80ede295a1f855c",
			}),
			// Copies of company settings, under org:<orgId>:settings
			// (src/tools/settings.ts). Only a cache: Neon holds the truth.
			SETTINGS_CACHE: bindings.kv({
				id: "524f7d06e8534cd5a0b26cbe3bd25e5a",
			}),
			// Workers AI, for the embeddings model (src/search/workers-ai.ts).
			// It has no local version: cf dev calls the real one, on your
			// account's free daily allowance. The tests never call it.
			AI: bindings.ai(),
			// "workers-ai", or "test" for the test embedder (vitest.config.ts).
			EMBEDDER: bindings.text("workers-ai"),
		},
	},
}));
