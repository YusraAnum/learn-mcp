import { bindings, defineConfig, exports } from "cf/config";
import { ACCOUNT_ID, environmentFor } from "./environments.ts";


// One config for every environment. The mode picks the names and IDs from
// environments.ts: cf dev runs in "development" mode, the tests in "test" mode,
// and npm run deploy names "production", after the typecheck and the tests.
export default defineConfig(({ mode }) => {
	const env = environmentFor(mode);
	return {
	// A deploy with a login for another account fails.
	accountId: ACCOUNT_ID,
	worker: {
		name: env.worker,
		...(env.domain && { domains: [env.domain] }),
		compatibilityDate: "2026-12-17", // newest date the installed local runtime supports; a later date fails
		entrypoint: "src/index.ts",
		// Every call makes several trips to Neon, which is in Ohio. So the Worker
		// runs near it, and those trips are short. The sign-in database (D1) is in
		// the eastern United States as well. A write also calls the user's Durable
		// Object, which stays near wherever that user first called from.
		placement: { region: "aws:us-east-2" },
		// Hashes passwords outside the Worker's 10 ms of CPU
		// (src/auth/password-hasher.ts). It stores nothing; "sqlite" is the
		// only kind the free plan has.
		exports: {
			PasswordHasher: exports.durableObject({ storage: "sqlite" }),
			// One per user per company: the rate limit and used confirmations
			// (src/state/user-state.ts).
			UserState: exports.durableObject({ storage: "sqlite" }),
			// Waits for a delivery, one run per approved order (src/reminders/workflow.ts).
			DeliveryReminder: exports.workflow({ name: `${env.worker}-delivery-reminder` }),
		},
		// Workers Logs: one entry per request, with its outcome and CPU time.
		// Bodies are never recorded and token headers are redacted. Query
		// strings are dropped too, because the sign-in pages carry a signed one.
		observability: {
			redactQueryString: true,
			logs: { enabled: true, invocationLogs: true },
			// Every request is traced: a small client's traffic is far below the
			// free allowance. With more, sample here (docs in OBSERVABILITY.md).
			traces: { enabled: true, headSamplingRate: 1 },
		},
		env: {
			// Better Auth's database: users, sessions, OAuth clients and
			// company memberships. Auth data only; business data goes to Neon.
			AUTH_DB: bindings.d1({
				id: env.authDb,
				name: `${env.worker}-auth`,
			}),
			// The public origin Better Auth issues tokens for. Tokens are bound
			// to this origin's /mcp, so it must be the URL clients connect to:
			// a deployed environment's own address, or localhost. (The
			// tests set their own value in vitest.config.ts.)
			BETTER_AUTH_URL: bindings.text(env.url),
			// Signs sessions and the OAuth query. .dev.vars locally; set with
			// cf workers secrets update BETTER_AUTH_SECRET when deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Seals confirmations (src/security/confirm.ts). Not the same key as
			// above: a leak of one says nothing about the other. Same places.
			CONFIRMATION_KEY: bindings.secret(),
			// 120 requests a minute per person and company, reads included
			// (src/security/limits.ts). The namespace is ours to choose.
			REQUEST_LIMIT: bindings.rateLimit({ namespace: env.rateLimit, simple: { limit: 120, period: 60 } }),
			// Neon, the business database (auth stays in D1), reached through
			// Hyperdrive, which keeps a warm pool of connections near the
			// database so each tool call skips the TCP + TLS + auth handshake.
			// The config (created by scripts/setup-hyperdrive.ts)
			// points at this step's Neon project, its DIRECT host, as stockroom_connector,
			// with query caching OFF. No connection string or password lives in
			// this file:
			// - deployed: the password is stored in the Hyperdrive config itself;
			// - cf dev: CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
			//   in the git-ignored .env (the dev branch, as the connector);
			// - tests: vitest.config.ts points it at the test Postgres.
			HYPERDRIVE: bindings.hyperdrive({
				id: env.hyperdrive,
			}),
			// The UserState objects of this same Worker. src/state/index.ts is the
			// only code that uses it, and it names each object from the token.
			USER_STATE: bindings.durableObject({ worker: env.worker, exportName: "UserState" }),
			// src/reminders/start.ts is the only code that uses it.
			DELIVERY_REMINDERS: bindings.workflow({ name: `${env.worker}-delivery-reminder`, worker: env.worker, exportName: "DeliveryReminder" }),
		},
	},
	};
});
