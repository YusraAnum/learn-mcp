import { bindings, defineConfig, exports, triggers } from "cf/config";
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
			// One per user per company: the draft order and the rate limit
			// (src/state/user-state.ts).
			UserState: exports.durableObject({ storage: "sqlite" }),
			// One per company: the calls it made this month (src/state/company-usage.ts).
			CompanyUsage: exports.durableObject({ storage: "sqlite" }),
			// Builds a yearly report in saved steps (src/reports/workflow.ts).
			GenerateSalesReport: exports.workflow({ name: `${env.worker}-sales-report` }),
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
				name: `${env.worker}-order-imports`,
				// Up to 5 messages (250 rows) per call, after at most 2 seconds of
				// waiting for more: a person is watching the status.
				maxBatchSize: 5,
				maxBatchTimeout: 2,
				// At most 2 calls at once, so an import never floods Neon.
				maxConcurrency: 2,
				// 4 more tries, over about 8 minutes (the delays are in the
				// consumer), then the message moves to the dead-letter queue.
				maxRetries: 4,
				deadLetterQueue: `${env.worker}-order-imports-dlq`,
			}),
			// Without a consumer here, those messages would be deleted unread and
			// their import would wait forever. It only marks their rows failed, so
			// it can keep trying for hours while a database is down.
			triggers.queue({
				name: `${env.worker}-order-imports-dlq`,
				maxBatchSize: 5,
				maxBatchTimeout: 2,
				maxConcurrency: 1,
				maxRetries: 40,
			}),
			// Events on their way to subscribers (src/events/consumer.ts).
			triggers.queue({
				name: `${env.worker}-events`,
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
			// points at the step-20 branch's DIRECT host as stockroom_connector,
			// with query caching OFF. No connection string or password lives in
			// this file:
			// - deployed: the password is stored in the Hyperdrive config itself;
			// - cf dev: CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
			//   in the git-ignored .env (the dev branch, as the connector);
			// - tests: vitest.config.ts points it at the test Postgres.
			HYPERDRIVE: bindings.hyperdrive({
				id: env.hyperdrive,
			}),
			// The enterprise company's own database, through its own Hyperdrive
			// config (also with query caching OFF). The tenants table names this
			// binding; src/db.ts picks it. One binding per dedicated company.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: env.hyperdriveEnterprise,
			}),
			// The UserState objects of this same Worker. src/state/index.ts is the
			// only code that uses it, and it names each object from the token.
			USER_STATE: bindings.durableObject({ worker: env.worker, exportName: "UserState" }),
			COMPANY_USAGE: bindings.durableObject({ worker: env.worker, exportName: "CompanyUsage" }),
			// Stripe, for the plans. src/billing/stripe.ts is the only code that
			// reads the two secrets. Set them like the ones above. The IDs of the
			// prices and of the settings of Stripe's own page aren't secret.
			STRIPE_SECRET_KEY: bindings.secret(),
			STRIPE_WEBHOOK_SECRET: bindings.secret(),
			STRIPE_PRICE_PRO: bindings.text(env.stripe.pricePro),
			STRIPE_PRICE_TEAM: bindings.text(env.stripe.priceTeam),
			STRIPE_PORTAL: bindings.text(env.stripe.portal),
			// "off" for a server listed in ChatGPT's directory: the limits stay, the
			// prices and payment links go (src/billing/links.ts, DISTRIBUTION.md).
			PLAN_LINKS: bindings.text(env.planLinks),
			// Where bulk_import_orders puts its rows (src/imports/messages.ts).
			ORDER_IMPORTS: bindings.queue({ name: `${env.worker}-order-imports` }),
			// Where events are put after an order is saved (src/events/messages.ts).
			SALES_EVENTS: bindings.queue({ name: `${env.worker}-events` }),
			// Runs of that Workflow. src/reports/runs.ts is the only code that uses it.
			SALES_REPORTS: bindings.workflow({ name: `${env.worker}-sales-report`, worker: env.worker, exportName: "GenerateSalesReport" }),
			// Copies of company settings, under org:<orgId>:settings
			// (src/tools/settings.ts). Only a cache: Neon holds the truth.
			SETTINGS_CACHE: bindings.kv({
				id: env.settingsKv,
			}),
			// Workers AI, for the embeddings model (src/search/workers-ai.ts).
			// It has no local version: cf dev calls the real one, on your
			// account's free daily allowance. The tests never call it.
			AI: bindings.ai(),
			// "workers-ai", or "test" for the test embedder (vitest.config.ts).
			EMBEDDER: bindings.text("workers-ai"),
		},
	},
	};
});
