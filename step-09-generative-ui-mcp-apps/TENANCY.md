# Tenancy decision record: Stockroom sales server (step 09)

A *tenant* is one customer company. One deployment serves them all, and no company may ever see another's data.

## The three ways to keep data apart

| | Shared tables + row-level security (pool) | A schema per company (bridge) | A database per company (silo) |
| --- | --- | --- | --- |
| **Isolation** | By policy on every row. One wrong policy or a role that bypasses it leaks | By schema name (`search_path`). One wrong path leaks | Separate database, role password and connection. Strongest |
| **Cost** | Lowest: small companies cost almost nothing | Low, but the catalog grows with every company | Highest: compute and storage per company |
| **Migrations** | One run | One run per schema; 800 companies means 800 runs that can drift | One run per database, so it must be automated |
| **Noisy neighbours** | Share one compute; need per-company limits | Same | None between databases |
| **Backups and restore** | Restoring one company means picking its rows out of a shared backup | Easier, one schema | Simple: restore or branch that database alone |
| **Compliance** | Hard to satisfy "our data in its own database" or a region | Usually not enough | Satisfies it |
| **Closing a company** | Delete its rows in every table | Drop the schema | Delete the database |

## Decision

- **Shared tables with forced row-level security for most companies.** Small distributors are many and cheap, and one migration updates them all.
- **A dedicated Neon database for the `enterprise` tier**, for a customer who must have, and pays for, its own.
- **No schema per company.** It has the migration cost of many databases without their isolation.

Both tiers run the same code, the same migrations and the same policies. Row-level security stays on in a dedicated database too, so a routing mistake shows an empty company instead of someone else's rows.

## How a request finds its data

1. The access token names the user and the company they picked when they connected. No tool takes either as input.
2. `src/tenant/context.ts` checks the membership and role in D1 on **every** request, then reads the company's row in `tenants` (no row means shared). A removed member gets 403 on their next call; if `tenants` can't be read, the request stops with 503 instead of guessing.
3. Every handler gets that one tenant context. Tools call `forTenant(tenant, ...)` and never learn the tier.
4. `src/db.ts`, the router, opens the binding the context names and sets the company for one transaction. An unknown binding is an error; it never falls back to the shared tables.

| Place that touches company data | How it gets the company |
| --- | --- |
| The sales tools (Neon) | `forTenant(tenant)`: `org_id = $1` in every query, and row-level security behind it |
| Company settings (Neon + KV) | The same, plus `tenantKey(tenant, "settings")`; the cached copy names its company and is checked when read |
| Members and invitations (D1) | `tenant.orgId` in every lookup. D1 has no row-level security, so tests cover each tool |
| Resources and prompts | No prompts. The only resources are the `ui://` screens (`src/widgets.ts`): HTML files that are the same for every company and hold no data. A screen gets data only from a tool call, and its buttons call the same tools with the user's own sign-in |
| Logs | Company ID, request ID, tool, error name and code. No rows, names or emails |
| Queue messages, Workflows, tasks, events (steps 12 to 15) | `TenantEnvelope`, turned back into a context by `resumeTenant()`, which re-checks membership and role at that moment |
| Durable Objects (step 11) | `tenantObjectName(tenant)` |

## A company's life

- **Created** when a user signs up; that user is its admin.
- **Invited:** an admin calls `invite_member`. The person signs in at `/invitations` and accepts.
- **Working in another company:** disconnect, connect again, choose it. Someone in two or more companies is asked every time. Older tokens keep speaking for their own company.
- **Removed:** `remove_member` deletes the membership and cancels invitations that person sent. Their next call is refused.
- **Given its own database:** `npm run db:place-company`, by the owner, while the company is still empty.
- **Closed:** there is no tool or script for this yet. It means, in order: delete the memberships and pending invitations (access stops at once), delete the KV entries under `org:<orgId>:`, delete its rows in every business table (or the dedicated database and its Hyperdrive config), delete its `tenants` and `organization` rows, and record who did it and when.

## Limits

- **The server sends no email.** An invitation counts only for a user whose email is *verified*, because anyone can sign up with someone else's address. Nothing in the server verifies addresses yet, so today an operator must confirm the person owns the address and set `emailVerified` in D1 by hand. Until then, nobody can accept.
- **Settings can be stale.** KV is eventually consistent, so another location may show old settings for about a minute after a change; a cached copy lives at most five minutes. Don't base a permission on a setting.
- **Two admins removing each other at the same moment** could leave a company with no admin. Nobody gains access, but an operator would have to repair it.
- **One extra database read per request**, to find the company's database. It is the price of a change taking effect on the next call.
- **Every tenant database carries the course's sample data.** Migrations 0001 to 0004 create the tables and also load the sample sheet and a `demo` company, so a dedicated database gets them too. No real company can be `demo`, and row-level security hides its rows, but `compare_designs` shows the sample sheet to everyone. For a paying client, keep the schema and the sample data in separate files from the start.
- **No per-company sign-in (SSO).** That part of the step is optional and wasn't built.

## Isolation results

Run on 2026-12-26 with all 286 tests passing, on a local Postgres with two databases, one shared and one dedicated. `test/tenancy/` tries to cross in both directions between a shared-tier and an enterprise company, and `test/search/tools.test.ts` and `test/policies-table.test.ts` do the same for policy passages:

| Attempt | Result |
| --- | --- |
| Every tool, looking for the other company's names, emails, IDs and orders | nothing found |
| A cursor pointing at the other company's order; its order number in raw SQL | only own rows |
| Reading each screen (`ui://`) as both companies | the same file, with no ID, email or order in it |
| The order form's customers and products | only the caller's own |
| Guessed resource URIs and prompts | refused |
| `list_orders` and `create_order` with their `org_id` filters removed | row-level security still holds |
| The other company's settings planted under this company's KV key | ignored |
| A company or user ID added to a tool's input; a token edited to name another company | no effect; 401 |
| Asking the policy search for the other company's rule | never returned; each company gets its own rule for the same question |
| The policy search with its `org_id` filter removed | row-level security still returns only the caller's passages |
| Writing a document or passage for the other company | refused |
| Replacing a document the other company has under the same name | the other company's copy is untouched |
| Choosing a company you don't belong to | 403 |
| A removed member, a demoted admin, background work queued before either | refused on the next call |

On the live server (2026-12-26), Alice in Claude and Bob in ChatGPT. After Alice saved SO-2026-0453 with the order form:

| Screen | Alice (shared tier) | Bob (enterprise) |
| --- | --- | --- |
| Orders in all | 453 | 452 |
| Orders from Mocha House on 2026-12-26 | SO-2026-0453 and SO-2026-0443 | SO-2026-0443 only |

A screen's buttons call the server's ordinary tools (`list_orders`, `create_order`), so every click goes through the same sign-in, membership and company checks as a call from the model.

Details are in [NOTES.md](NOTES.md). Membership changes and two-company users were tested live in step 7, not again here; the tests above cover them.

**Would the suite notice a leak?** In step 7, four were planted, one at a time, in copies of that step's code. This was not repeated in steps 8 and 9:

| Planted leak | Tests that failed (of 45) |
| --- | --- |
| Settings cached under `settings`, without the company | 4 |
| The router always using the shared database | 5 |
| Trusting the token without checking membership | 3 |
| The `orders` and `customers` policies letting every row through | 3 |
