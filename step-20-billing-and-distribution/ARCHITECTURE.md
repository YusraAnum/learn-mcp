# Architecture: Stockroom sales server (step 20)

The boundaries of this server: which file alone may do what. I decided rules 1 to 4 on 27 December 2026, after seeing what the code did that day. Rule 5 is the bootcamp's own tenancy rule. Step 20 added Stripe's secrets to rule 3, the company's object to rule 2, and rule 6. `scripts/check-architecture.sh` checks them on every push.

**Rules and code change apart.** An agent may propose a change to a rule. It never changes a rule and the code it governs in one commit. If the check fails, a person decides which of the two is wrong.

## How a request travels

`src/index.ts` checks the token (`src/auth/`), counts the request (`src/security/limits.ts`), works out the company, user, role, plan and database once (`src/tenant/context.ts`), counts the call against the plan (`src/billing/usage.ts`), then runs the tool. A tool reaches data only through `forTenant()` in `src/db.ts`. Queue messages and Workflow runs carry an envelope, and `resumeTenant()` checks the person's rights and the company's plan again before anything is done.

Stripe's messages come with no user. `src/billing/webhook.ts` checks the signature, and `src/db.ts` finds the company through one lookup that takes one ID and gives one company.

## The rules

| # | Rule | Why |
| --- | --- | --- |
| 1 | Only `src/db.ts` imports the database driver, opens a transaction or sets the company | Row-level security protects a query only if the company was set first. With one door, no tool can forget it |
| 2 | Only `src/tenant/names.ts` builds a name that starts with a company, and only `src/state/index.ts` picks a user's or a company's Durable Object | KV and Durable Objects have no row-level security: the name keeps companies apart |
| 3 | Each secret is read in one file: the sign-in key in `src/auth/auth.ts`, the confirmation key in `src/security/confirm.ts`, a connection string in `src/db.ts`, the two Stripe secrets in `src/billing/stripe.ts` | A mistake in a tool can't leak what the tool never holds |
| 4 | Screens (`widgets/`) take only the `*-output.ts` files from the server, and nothing imports `src/index.ts` | A screen runs in the user's client, so server code must not end up in it |
| 5 | No tool takes a company or user ID as input | Both come from the verified token. A model can be talked into passing another ID |
| 6 | Only `src/billing/store.ts` writes a company's plan, and only `src/billing/webhook.ts` asks it to | A plan changes when Stripe's signed message says so. No tool, page or chat can give a plan away |

## What checks them

| Check | What it adds |
| --- | --- |
| `scripts/check-architecture.sh` | A text search for each rule. It names the rule, file and line, and also fails if a folder is missing, a search fails, or an allowed file no longer does what the rule allows |
| `test/node/architecture.test.ts` | Finer rules, such as: queue messages always carry the envelope, nothing changes the audit log, only one file calls an address that a client gave |
| `test/tenancy/cross-tenant.test.ts` | What a search can't see: that the queries and policies really keep two companies apart |

The top comment of the script says what it can't catch.
