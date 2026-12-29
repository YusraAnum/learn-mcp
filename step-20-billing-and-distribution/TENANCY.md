# Tenancy decision record: Stockroom sales server (step 20)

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
| Skills (`src/skills/`) | The shared skill is one file with no company's data. The playbook is built from the caller's own row, `forTenant(tenant)`, on every `skills/list`, `skills/get` and `resources/read`. Its address is the same for every company and names none. Every answer is `cacheScope: "private"` with `ttlMs: 0`, and nothing is kept in KV |
| Resources and prompts | No prompts. The only listed resources are the `ui://` screens (`src/widgets.ts`): HTML files that are the same for every company and hold no data. A screen gets data only from a tool call, and its buttons call the same tools with the user's own sign-in |
| Logs | Company ID, request ID, tool, error name and code. No rows, names or emails |
| Queue messages (`src/imports/`) | Every message carries the `TenantEnvelope`. The consumer calls `resumeTenant()` for each one, which re-checks membership and role at that moment, and the import must belong to that company and user. To record that an import was refused or given up, it uses the company alone (`routeForRecords()`), and never writes an order that way |
| Confirmations (`src/security/confirm.ts`) | The seal holds the company and the user, and used ones are remembered in that person's own object |
| Audit log (`src/security/audit.ts`) | `forTenant(company)`, in the company's own database, under the same row-level security. The Worker can only add and read |
| Request limit (`src/security/limits.ts`) | Counted under `tenantObjectName()`, the person in that company |
| Workflow runs (`src/reports/`) | A run's parameters are the `TenantEnvelope` and the report ID; the dates come from the report's own row. Every step that touches data calls `resumeTenant()` again. A run ID names no company, so the tools first find the report in the caller's own database, and only then touch the run. Cloudflare keeps each step's result for 3 days after the run ends: IDs and totals, no names |
| MCP tasks (`src/tasks/`) | A task ID is a report's ID. `tasks/get`, `tasks/update` and `tasks/cancel` run behind the same sign-in as the tools and first look the report up in the caller's own company, `forTenant(tenant)`; another company's ID is answered like one that doesn't exist. Anyone in the company may read a task, only the person who started it may answer its question, and only they or an admin may cancel it |
| Events (`src/events/`) | An event is a row in the company's own `events` table, written under row-level security in the same transaction as the order. A queue message carries the `TenantEnvelope` and an ID, never the event's data, so a message with a wrong company finds nothing. The consumer asks only people who are members **now**, and calls `resumeTenant()` again before every single delivery. `events/poll` and `list_recent_events` use `forTenant(tenant)`. A cursor is a place in one company's own list and names no company |
| Event subscriptions (`UserState`) | In the subscriber's own object, `org:<orgId>:user:<userId>`, with the address and its signing key. The subscription ID is made from the company, person, address, event and arguments, and no method accepts it as input |
| Plans and payments (`src/billing/`, Neon) | `company_billing`, `checkout_sessions` and `stripe_events` under the same row-level security, in the shared database for every company. A Stripe message finds its company through `company_for_stripe_id()`, which takes one ID and gives one company |
| Monthly count (`CompanyUsage`) | One object for each company, `org:<orgId>`. Everybody in a company shares it, and no other company's call reaches it |
| Durable Objects (`src/state/`) | One `UserState` per user per company, named by `tenantObjectName(tenant)`: `org:<orgId>:user:<userId>`. The name is the only thing that keeps them apart, because there is no row-level security here, so one file builds it and a test fails if any other code reaches the binding. Membership is checked before the object is opened |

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

- **A playbook is text a person typed, and a model reads it.** It sits in a JSON block marked as data, on one line per value, with no hidden characters, and only admins can write it. That lowers the risk that a model follows it as an instruction; it can't remove it. So no permission rests on it: every tool still checks the role itself.
- **A removed member's draft stays in their object** until it is 24 hours old. They can't reach it, and nobody else can either.
- **The rate limit is per user, not per company.** Ten users of one company can make 200 changes a minute together. A per-company limit would use the object named after the company alone.
- **An import refused half way keeps the orders it already saved.** No tool removes them.
- **Any member can read the company's reports**, drafts too. They can already see the same sales with `get_sales_summary`.
- **A removed person's waiting task ends within the hour, not at once.** While a report waits for its size to be confirmed, the run asks every hour whether that person is still a member. An answer of theirs is refused immediately.
- **Every event asks every member's object once.** Fine for companies of tens of people; one with thousands would need a list of subscribers in an object named after the company.
- **An address is checked just before each delivery, not during it.** Workers can't connect to the exact address that was checked, so a name could change in between. Cloudflare's `fetch` doesn't reach private networks either.
- **A removed member who still has an address of ours** gets one last message, saying the subscription is over. It holds no data of the company.
- **Events are kept for ever.** No script deletes old ones yet.
- **A sign-off step is a reminder, not a lock.** The model tells the user who must approve, but `create_order` doesn't check that anyone did.

## Isolation results

Run on 2026-12-29 with all 653 tests passing, on a local Postgres with two databases, one shared and one dedicated. `test/tenancy/` tries to cross in both directions between a shared-tier and an enterprise company, and `test/search/tools.test.ts` and `test/policies-table.test.ts` do the same for policy passages:

| Attempt | Result |
| --- | --- |
| Every tool, looking for the other company's names, emails, IDs and orders | nothing found |
| A cursor pointing at the other company's order; its order number in raw SQL | only own rows |
| Reading each screen (`ui://`) as both companies | the same file, with no ID, email or order in it |
| The order form's customers and products | only the caller's own |
| `skills/list`, `skills/get` and `resources/read` as each company, and both at the same moment | the same shared skill; only the caller's own playbook, with a different digest |
| Reading the playbook before the company has one | "No skill is served", never the other company's |
| Guessed skill addresses, or a company ID added to a skill request | refused; no effect |
| Guessed resource URIs and prompts | refused |
| `list_orders` and `create_order` with their `org_id` filters removed | row-level security still holds |
| The other company's settings planted under this company's KV key | ignored |
| A company or user ID added to a tool's input; a token edited to name another company | no effect; 401 |
| Asking the policy search for the other company's rule | never returned; each company gets its own rule for the same question |
| The policy search with its `org_id` filter removed | row-level security still returns only the caller's passages |
| Writing a document or passage for the other company | refused |
| Replacing a document the other company has under the same name | the other company's copy is untouched |
| The same user ID in two companies | two objects: separate drafts and separate limits |
| Another company's customer, product or draft ID in a draft | the same answer as one that doesn't exist |
| A company, user or object name added to a draft tool's input | no effect; the other company's draft is untouched |
| A queue message with the company, user or import ID changed | nothing written, and the other import still finishes |
| The other company's customer and product in an import file | the same reason as names that don't exist |
| Asking for the status of the other company's import | the same answer as an ID that doesn't exist |
| Someone removed or demoted half way through an import | the remaining rows are refused, with a reason |
| Asking for, or approving, the other company's report | the same answer as an ID that doesn't exist |
| The other company's task ID in `tasks/get`, `tasks/update`, `tasks/cancel` and `continue_or_cancel_report` | the same answer as an ID that doesn't exist, and that task goes on |
| A colleague, even an admin, answering a question asked of someone else | refused, and the task keeps waiting |
| The person who started a task removed while it waits in `input_required` | cancelled, with the reason; no order is read |
| An approval from the other company sent straight to a run | refused, not published |
| A run started with the company, user or report ID changed | no report written or changed |
| An approver demoted or removed, or the starter removed, between approval and publishing | refused, not published |
| The other company's cursor in `events/poll`, or its event ID in `list_recent_events` | only the caller's own events |
| An event of one company while both have a subscriber | delivered only to its own company's subscriber |
| The same address, event and arguments subscribed in both companies | two subscriptions; neither can end the other's |
| An event message or subscription message with the company or user changed | nothing delivered |
| Someone removed between the order and the delivery | no event; one notice that the subscription is over, and it is deleted |
| A confirmation given to an admin of the other company, or to a colleague | refused, nothing changed |
| An audit line written for, or read by, the other company | refused by the database; not in the list |
| A Stripe payment for one company that names the other in its metadata | only the company that opened the payment page changes |
| Reading, changing or claiming the other company's Stripe IDs | refused by the database |
| One company at its limit | the other company's calls go on, and its count doesn't move |
| Choosing a company you don't belong to | 403 |
| A removed member, a demoted admin, background work queued before either | refused on the next call |

Membership changes and two-company users were tested live in step 7, not again here; the tests above cover them.

**Would the suite notice a leak?** In step 7, four were planted, one at a time, in copies of that step's code. This was not repeated in steps 8 to 10. In step 11 one more was planted: naming the object after the user alone, without the company. Two tests failed. In step 12, four bugs were planted in the import code (see that step's `NOTES.md`), and in step 13 four in the report code. In step 14, five were planted in the task code, and in step 15 five in the events code. In step 16, eight were planted in the security code (`NOTES.md`), one of them a confirmation not tied to its company and user. Each fails at least one test.

| Planted leak | Tests that failed (of 45) |
| --- | --- |
| Settings cached under `settings`, without the company | 4 |
| The router always using the shared database | 5 |
| Trusting the token without checking membership | 3 |
| The `orders` and `customers` policies letting every row through | 3 |
