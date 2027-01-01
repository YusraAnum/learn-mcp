# Architecture: moiz-stockroom-inventory (step 21)

The boundaries of this server: which file alone may do what. Rules 1 to 4 are the ones I decided on 27 December 2026 for the sales server, and rule 5 is the bootcamp's own tenancy rule. This product starts from the same code, so they came along. The rules for the sales server's payments were left out together with its payment code. `scripts/check-architecture.sh` checks the rules.

**Rules and code change apart.** An agent may propose a change to a rule. It never changes a rule and the code it governs in one commit. If the check fails, a person decides which of the two is wrong.

## How a request travels

`src/index.ts` checks the token (`src/auth/`), counts the request (`src/security/limits.ts`), works out the company, user, role and database once (`src/tenant/context.ts`), then runs the tool. A tool reaches data only through `forTenant()` in `src/db.ts`. Work that runs later carries an envelope, and `resumeTenant()` checks the person's rights again before anything is done. The delivery reminder acts for no person: `companyRoute()` gives it only the place of the company's data.

## The rules

| # | Rule | Why |
| --- | --- | --- |
| 1 | Only `src/db.ts` imports the database driver, opens a transaction or sets the company | Row-level security protects a query only if the company was set first. With one door, no tool can forget it |
| 2 | Only `src/tenant/names.ts` builds a name that starts with a company, and only `src/state/index.ts` picks a user's Durable Object | Durable Objects have no row-level security: the name keeps companies apart |
| 3 | Each secret is read in one file: the sign-in key in `src/auth/auth.ts`, the confirmation key in `src/security/confirm.ts`, a connection string in `src/db.ts` | A mistake in a tool can't leak what the tool never holds |
| 4 | Screens (`widgets/`) take only the `*-output.ts` files from the server, and nothing imports `src/index.ts` | A screen runs in the user's client, so server code must not end up in it |
| 5 | No tool takes a company or user ID as input | Both come from the verified token. A model can be talked into passing another ID |

## What checks them

| Check | What it adds |
| --- | --- |
| `scripts/check-architecture.sh` | A text search for each rule. It names the rule, file and line, and also fails if a folder is missing, a search fails, or an allowed file no longer does what the rule allows |
| `test/node/architecture.test.ts` | Finer rules, such as: nothing changes the audit log, and only one file calls an address that a client gave |
| `test/tenancy/cross-tenant.test.ts` | What a search can't see: that the queries and policies really keep two companies apart |

The top comment of the script says what it can't catch.
