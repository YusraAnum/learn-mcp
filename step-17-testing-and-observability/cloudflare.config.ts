import { bindings, defineConfig, exports, triggers } from "cf/config";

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
		name: "learn-mcp-step-17",
		compatibilityDate: "2026-12-17", // newest date the installed local runtime supports; a later date fails
		entrypoint: "src/index.ts",
		// Hashes passwords outside the Worker's 10 ms of CPU
		// (src/auth/password-hasher.ts). It stores nothing; "sqlite" is the
		// only kind the free plan has.
		exports: {
			PasswordHasher: exports.durableObject({ storage: "sqlite" }),
			// One per user per company: the draft order and the rate limit
			// (src/state/user-state.ts).
			UserState: exports.durableObject({ storage: "sqlite" }),
			// Builds a yearly report in saved steps (src/reports/workflow.ts).
			GenerateSalesReport: exports.workflow({ name: "learn-mcp-step-17-sales-report" }),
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
		// This same Worker also reads the import queue (src/imports/consumer.ts).
		triggers: [
			triggers.queue({
				name: "learn-mcp-step-17-order-imports",
				// Up to 5 messages (250 rows) per call, after at most 2 seconds of
				// waiting for more: a person is watching the status.
				maxBatchSize: 5,
				maxBatchTimeout: 2,
				// At most 2 calls at once, so an import never floods Neon.
				maxConcurrency: 2,
				// 4 more tries, over about 8 minutes (the delays are in the
				// consumer), then the message moves to the dead-letter queue.
				maxRetries: 4,
				deadLetterQueue: "learn-mcp-step-17-order-imports-dlq",
			}),
			// Without a consumer here, those messages would be deleted unread and
			// their import would wait forever. It only marks their rows failed, so
			// it can keep trying for hours while a database is down.
			triggers.queue({
				name: "learn-mcp-step-17-order-imports-dlq",
				maxBatchSize: 5,
				maxBatchTimeout: 2,
				maxConcurrency: 1,
				maxRetries: 40,
			}),
			// Events on their way to subscribers (src/events/consumer.ts).
			triggers.queue({
				name: "learn-mcp-step-17-events",
				// Each message may wait for up to 5 slow receivers, so few at a time.
				maxBatchSize: 3,
				maxBatchTimeout: 1,
				maxConcurrency: 5,
				// 4 more tries over about 8 minutes. No dead-letter queue: the event
				// is still in the outbox, and the subscription keeps its place there.
				maxRetries: 4,
			}),
		],
		env: {
			// Better Auth's database: users, sessions, OAuth clients and
			// company memberships. Auth data only; business data goes to Neon from step 5.
			AUTH_DB: bindings.d1({
				id: "eec2140b-0759-4d99-8d55-b0125c0dfc87",
				name: "learn-mcp-step-17-auth",
			}),
			// The public origin Better Auth issues tokens for. Tokens are bound
			// to this origin's /mcp, so it must be the URL clients connect to:
			// the workers.dev URL in production mode, localhost otherwise. (The
			// tests set their own value in vitest.config.ts.)
			BETTER_AUTH_URL: bindings.text(
				mode === "production"
					? "https://learn-mcp-step-17.learn-mcp-3-a02.workers.dev"
					: "http://localhost:8787",
			),
			// Signs sessions and the OAuth query. .dev.vars locally; set with
			// cf workers secrets update BETTER_AUTH_SECRET when deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Seals confirmations (src/security/confirm.ts). Not the same key as
			// above: a leak of one says nothing about the other. Same places.
			CONFIRMATION_KEY: bindings.secret(),
			// 120 requests a minute per person and company, reads included
			// (src/security/limits.ts). The namespace is ours to choose.
			REQUEST_LIMIT: bindings.rateLimit({ namespace: "1601", simple: { limit: 120, period: 60 } }),
			// Neon, the business database (auth stays in D1), reached through
			// Hyperdrive, which keeps a warm pool of connections near the
			// database so each tool call skips the TCP + TLS + auth handshake.
			// The config (created by scripts/setup-hyperdrive.ts)
			// points at the step-17 branch's DIRECT host as stockroom_connector,
			// with query caching OFF. No connection string or password lives in
			// this file:
			// - deployed: the password is stored in the Hyperdrive config itself;
			// - cf dev: CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
			//   in the git-ignored .env (the dev branch, as the connector);
			// - tests: vitest.config.ts points it at the test Postgres.
			HYPERDRIVE: bindings.hyperdrive({
				// The learn-mcp-step-17 config.
				id: "c0066c615f9e4f96be46513ae7995994",
			}),
			// The enterprise company's own database, through its own Hyperdrive
			// config (also with query caching OFF). The tenants table names this
			// binding; src/db.ts picks it. One binding per dedicated company.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				// The learn-mcp-step-17-enterprise config.
				id: "81386cda90d3440eabcc5eb13b26b132",
			}),
			// The UserState objects of this same Worker. src/state/index.ts is the
			// only code that uses it, and it names each object from the token.
			USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-17", exportName: "UserState" }),
			// Where bulk_import_orders puts its rows (src/imports/messages.ts).
			ORDER_IMPORTS: bindings.queue({ name: "learn-mcp-step-17-order-imports" }),
			// Where events are put after an order is saved (src/events/messages.ts).
			SALES_EVENTS: bindings.queue({ name: "learn-mcp-step-17-events" }),
			// Runs of that Workflow. src/reports/runs.ts is the only code that uses it.
			SALES_REPORTS: bindings.workflow({ name: "learn-mcp-step-17-sales-report", worker: "learn-mcp-step-17", exportName: "GenerateSalesReport" }),
			// Copies of company settings, under org:<orgId>:settings
			// (src/tools/settings.ts). Only a cache: Neon holds the truth.
			SETTINGS_CACHE: bindings.kv({
				id: "35ca8c9353cc4332bc691768b3debe07",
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
