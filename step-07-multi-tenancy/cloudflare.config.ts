import { bindings, defineConfig } from "cf/config";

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
		name: "learn-mcp-step-07",
		compatibilityDate: "2026-12-17", // newest date workerd 1.20261217 supports; today (2026-12-20) fails locally
		entrypoint: "src/index.ts",
		env: {
			// Better Auth's database: users, sessions, OAuth clients and
			// company memberships. Auth data only; business data goes to Neon from step 5.
			AUTH_DB: bindings.d1({
				id: "7cb3e911-1ffd-4506-9b58-db25204125c6",
				name: "learn-mcp-step-07-auth",
			}),
			// The public origin Better Auth issues tokens for. Tokens are bound
			// to this origin's /mcp, so it must be the URL clients connect to:
			// the workers.dev URL in production mode, localhost otherwise. (The
			// tests set their own value in vitest.config.ts.)
			BETTER_AUTH_URL: bindings.text(
				mode === "production"
					? "https://learn-mcp-step-07.yusra-mcp-2026.workers.dev"
					: "http://localhost:8787",
			),
			// Signs sessions and the OAuth query. .dev.vars locally; set with
			// cf workers secrets update BETTER_AUTH_SECRET when deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Neon, the business database (auth stays in D1), reached through
			// Hyperdrive, which keeps a warm pool of connections near the
			// database so each tool call skips the TCP + TLS + auth handshake.
			// The config (created by hand: docs/cloudflare-cli-with-your-agent.md)
			// points at the step-07 branch's DIRECT host as stockroom_connector,
			// with query caching OFF. No connection string or password lives in
			// this file:
			// - deployed: the password is stored in the Hyperdrive config itself;
			// - cf dev: CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
			//   in the git-ignored .env (the dev branch, as the connector);
			// - tests: vitest.config.ts points it at the test Postgres.
			HYPERDRIVE: bindings.hyperdrive({
				// The learn-mcp-step-07 config.
				id: "bda35b41a2d344b0ab2a9ae924368fc8",
			}),
			// The enterprise company's own database, through its own Hyperdrive
			// config (also with query caching OFF). The tenants table names this
			// binding; src/db.ts picks it. One binding per dedicated company.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				// The learn-mcp-step-07-enterprise config.
				id: "5514e95866114e0ca7e09c0574201040",
			}),
			// Copies of company settings, under org:<orgId>:settings
			// (src/tools/settings.ts). Only a cache: Neon holds the truth.
			SETTINGS_CACHE: bindings.kv({
				id: "9a002d569a2c49fea567969b7807fd6e",
			}),
		},
	},
}));
