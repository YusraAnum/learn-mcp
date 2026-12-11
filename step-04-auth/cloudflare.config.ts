import { bindings, defineConfig } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-11",
		entrypoint: "src/index.ts",
		env: {
			NOTES: bindings.kv({
				id: "355e27f4f83a4bc88e02b9eaf0172907",
			}),
			// Better Auth's database: users, sessions, OAuth clients and
			// company memberships. Auth data only; business data goes to Neon from step 5.
			AUTH_DB: bindings.d1({
				id: "2e85d91b-b4a7-4cb7-a951-199f2a05e423",
				name: "learn-mcp-step-04-auth",
			}),
		},
	},
});
