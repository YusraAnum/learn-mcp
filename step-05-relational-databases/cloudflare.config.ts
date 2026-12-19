import { bindings, defineConfig } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

// A function, so the config can depend on the mode. This step builds through
// Wrangler, where the mode is undefined unless passed, so production is
// opt-in: npm run deploy runs cf deploy --mode production. Anything else
// (cf dev, a deploy without the flag) gets localhost, which no real client
// can use, so a mistake fails closed instead of issuing tokens for the wrong URL.
export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-17",
		entrypoint: "src/index.ts",
		env: {
			// Step 5's own notes namespace, never step 4's. Temporary: the notes
			// tools and this binding are replaced by Neon sales data in this step.
			NOTES: bindings.kv({
				id: "ca759cfe4d9b4275bab3d47167c2dd31",
			}),
			// Better Auth's database: users, sessions, OAuth clients and
			// company memberships. Auth data only; business data goes to Neon from step 5.
			AUTH_DB: bindings.d1({
				id: "4e9e0119-6aaa-4b13-8ec0-68c017dc047f",
				name: "learn-mcp-step-05-auth",
			}),
			// The public origin Better Auth issues tokens for. Tokens are bound
			// to this origin's /mcp, so it must be the URL clients connect to:
			// the workers.dev URL in production mode, localhost otherwise. (The
			// tests set their own value in vitest.config.ts.)
			BETTER_AUTH_URL: bindings.text(
				mode === "production"
					? "https://learn-mcp-step-05.yusra-mcp-2026.workers.dev"
					: "http://localhost:8787",
			),
			// Signs sessions and the OAuth query. .dev.vars locally; set with
			// cf workers secrets update BETTER_AUTH_SECRET when deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Neon, the business database (auth stays in D1). The *pooled*
			// connection string of a Neon branch: the dev branch in .dev.vars,
			// the step-05 branch when deployed (cf workers secrets update DATABASE_URL).
			// Step 6 replaces this secret with a Hyperdrive binding.
			DATABASE_URL: bindings.secret(),
		},
	},
}));
