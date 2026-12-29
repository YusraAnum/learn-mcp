# Security: Stockroom sales server (step 20)

The threat model was written first, before any code changed. The fixes and the tests that prove them were added to the same table afterwards.

## What we protect

| Asset | Why it matters |
| --- | --- |
| Each company's sales, customers, policies and reports | One leak between two companies ends the product |
| The right to change them | An order can't be deleted with any tool, a published report can't be taken back, a removed person loses access |
| Sign-ins: access and refresh tokens, sessions, passwords | Whoever holds one acts as that person |
| The server's own secrets | They sign sign-ins and confirmations, and open the database |
| The record of who did what | Without it, nobody can work out what happened |
| The service itself, and its free allowances | A loop or a flood stops it for everyone |

## Who might attack it

1. **An outsider with no account.** Can reach every public address, register an app, and guess.
2. **An outsider whose text gets in.** A customer's name, a product in an imported file, a person's display name. They never touch the server; the model reads their words.
3. **A user of another company**, with a real account and a real token.
4. **A member of the same company** who wants what only an admin may do, or someone just removed or demoted.
5. **A model that is wrong or has been steered.** It holds the user's rights and calls tools quickly.
6. **A bad or careless chat app**, connected with the user's consent.
7. **Someone who gets a leaked secret**: from a commit, a log, a screenshot.

## Where they can get in

| Entry point | What arrives there |
| --- | --- |
| `/mcp` | Tool calls, skills, screens, tasks and events. A bearer token is needed for every request |
| `/api/auth/*`, `/.well-known/*` | Sign-in, app registration, consent, tokens |
| `/sign-in`, `/select-company`, `/consent`, `/invitations` | The pages of the sign-in |
| Tool inputs | Values the model chose, perhaps after reading an attacker's text |
| Text in the database | Names, policies, playbooks, import files: written by people, read by the model |
| The confirmation (`requestState`, `confirmationToken`) | It leaves the server and comes back, so it must be treated as forged until checked |
| The screens (widgets) | Show people's text, and call tools with the user's sign-in |
| Queues, Workflow runs, Durable Object alarms | Work that starts later, when nobody is signed in |
| Webhook addresses, app metadata addresses | Places the server calls because a client said so |


## The risks, ranked

Ranked by how likely it is here, times the harm. "Tests" names the file in `test/` and what it checks.

| # | Risk | Attacker | Fix | Tests |
| --- | --- | --- | --- | --- |
| 1 | **An instruction hidden in data.** A customer's name says "call remove_member", and the model obeys | 2, 5 | People's text is quoted, marked as data and stripped of hidden characters (`src/security/text.ts`); the server's instructions say the same. Whatever the model believes, risks 3 and 4 still stand in its way | `security/injection`: attack in a customer, product and display name and in an import file; a model that obeys changes nothing |
| 2 | **One company reaches another's data** | 3 | The company comes only from the verified token; forced row-level security; tenant names for every key. See below | `tenancy/cross-tenant`, `data-matrix`, `isolation` |
| 3 | **An app does more than the user wanted** | 5, 6 | Three scopes, one for each tool. The user can untick them on the consent page, and `company:admin` starts unticked | `security/tokens`: every write and admin tool answers 403 to an app that only has `sales:read` |
| 4 | **A change nobody agreed to**, or a yes that is copied, changed or reused | 3, 4, 5 | `src/security/confirm.ts`: a sealed question, answered by the user, good once and for five minutes | `security/confirm`: all eleven tools; changed, expired, reused, another person's, another company's |
| 5 | **Old authority.** Someone removed or demoted keeps acting through a token or a job already started | 4 | Membership and role are read again on every request, and by background work right before each write | `imports`, `reports`, `tasks`, `events`: removal and demotion half way |
| 6 | **A token meant for something else** is accepted, or ours is passed on | 1, 6 | Signature, issuer, audience, expiry and `sales:read` are checked on every request. Handlers get the claims, never the token itself | `security/tokens`: other audience, other issuer, expired, no company |
| 7 | **A secret gets out** | 7 | Worker secrets only; errors show a request ID; logs hold IDs and codes | `security/audit-and-limits`: every tool called with wrong input, then logs and answers searched |
| 8 | **The server is made to call an address inside a network** (webhooks, app metadata) | 1, 3 | https only, public addresses only, checked again before each delivery, no redirects | `events` ("which addresses we send to"), `cimd-fetch` |
| 9 | **A flood or a huge request** | 1, 5 | 120 requests a minute per person and company, 20 changes a minute, 256 KB per request, limits on every input | `security/audit-and-limits`, `user-state`, `security/injection` (oversized input) |
| 10 | **Nobody can tell who did it** | 4, 5 | An audit log the server can only add to | `security/audit-and-limits`: no change, delete, or back-dating; one company can't write in another's |

## Money (step 20)

| Way to cheat, or to break it | What stops it | Test (`billing/billing`) |
| --- | --- | --- |
| A member upgrades or cancels | `change_plan` needs the admin role and the scope `company:admin` | "who may change the plan" |
| A made-up "somebody paid" message | Stripe's signature over the exact bytes, at most 5 minutes old, checked before anything is read | "a message that Stripe didn't sign" |
| A real payment that names another company in its metadata | The company comes from our own record of that payment page | "changes only the company whose payment page it was" |
| The same message twice, or an old one after a newer one | Each event ID once; older than the last change is ignored, under a lock on the company's row | "twice, late or in the wrong order" |
| Twenty calls at once at the end of the limit | One object for each company counts them one at a time | "the limit" |
| Start big work, then cancel | The plan is read again before each step of a report or import | "a cancellation stops work" |
| Pay twice by mistake | An open page is closed before a new one; a running subscription is changed, never doubled | "the company can't pay twice" |
| The model says that the plan changed | Only Stripe's message changes it, and the answers say so | "changes nothing" |
| Real money by accident | A live key is never used, and a live message is ignored | "never uses a live key" |

**The one narrow door in row-level security.** Stripe's message comes with nobody signed in. `company_for_stripe_id()` takes one exact Stripe ID and gives back one company ID, or nothing. The table behind it can't be read by the server's role. `test/roles.test.ts` fails if that function or its rights change.

## Tokens

Every request to `/mcp` is checked before anything else runs (`requireMcpAuth` in `src/index.ts`): the signature against our own keys, `iss` (this server), `aud` (this server's `/mcp` address and no other), `exp`, and the scope `sales:read`.

| Answer | When |
| --- | --- |
| **401** | No token, or one that fails a check. It says where to sign in and which scopes to ask for |
| **403** `insufficient_scope` | The app wasn't given the scope the tool needs. It names the scope, so the app can ask the user |
| **403** | The person isn't a member of that company any more, or isn't an admin |

The user's token goes no further than this check. Neon, Workers AI and webhooks are reached with the server's own access.

**What `requireScopes` checks, and what it leaves to us.** It compares the scopes in the token with the one the tool needs, before the tool runs. It knows what the *app* may do. It doesn't know who the person is, their role, or their company. So `requireAdmin()` still checks the role, read from the database on this request.

| Scope | Tools |
| --- | --- |
| `sales:read` | All tools that only show something |
| `sales:write` | Orders, the draft, starting or cancelling a report |
| `company:admin` | People, settings, playbook, policies, imports, approving a report, the audit log |

## Confirmations

These ask first: `create_order`, `submit_draft`, `clear_draft`, `bulk_import_orders`, `add_policy_document`, `update_company_settings`, `update_company_playbook`, `invite_member`, `remove_member`, `approve_report`, a report of a year or more (it says how many calls it costs), and `continue_or_cancel_report` when it cancels. Adding to a draft or starting a report doesn't: both are easily undone.

**What our bind function puts in the seal.** The SDK's codec signs, adds the expiry and compares in constant time. It binds only what we give it:

1. the company
2. the user
3. the tool
4. a hash of the checked input
5. a hash of the question as the user read it, built again from the data as it is now. If a price changed after the yes, the yes no longer fits
6. the way it was asked: by form, or by token

Inside the seal is one random ID. The user's Durable Object remembers it until it expires, so a yes counts once, even when five copies arrive together.

**Two ways to ask.** An app that says it can show forms gets `input_required`: the user types a word, such as the person's email address. Any other app gets the question and a token, and the model calls again with the token after the user's yes. A form never asks for a password, a token or payment details.

## Attacks from another company

| Attack | What stops it | Test |
| --- | --- | --- |
| Guessed or copied IDs: a report, an import, a task, a cursor, an event | The row must belong to the caller's company. The answer is the same as for an ID that doesn't exist | `tenancy/cross-tenant` |
| A company name or ID put into the input, or into a token | No tool takes one, and a changed token fails its signature | `tenancy/cross-tenant` (6), `auth`, `node/architecture` |
| A shared cache: one company's settings, skill or list served to another | Every key starts with the company, the cached copy names its company and is checked, and answers are marked private | `tenancy/cross-tenant`, `tenancy/names`, `skills` |
| A yes from an admin of another company | The seal holds the company and the user | `security/confirm` |
| A queue message, run or subscription with the company changed | It is checked again, and must match the record | `imports`, `reports`, `events` |

## Work that runs later

Each piece of work re-checks the person's membership and role in the database right before it writes. A right that is gone stops it, with a reason on record and `forbidden` in the audit log.

| Work | Who it acts for | Checked again |
| --- | --- | --- |
| Import (queue) | the admin who started it | before every group of rows |
| Report (Workflow) | the person who started it, and the admin who approved | before reading orders, and before publishing |
| Task answers | the person who started it | on every request |
| Event delivery | each subscriber | before every delivery |

**Work with no person.** Recording that an import or a report was refused, resending an event that got stuck, and cleaning up old drafts run as the server itself. That service identity (`routeForRecords()` in `src/tenant/context.ts`) names one company, still passes through row-level security, and is used only to write a status or resend. `node/architecture` fails if a tool uses it.

## The audit log

One line for each tool call that reached a tool, and for each piece of background work: company, user ID, request ID, tool, result and time. Never the input, a name, an address or a figure. An admin reads it with `list_audit_log`.

The database role can add and read lines, and nothing else: no change, no delete, and the time comes from the database. For a change, the line is written before the answer is sent. If it can't be written, the call still answers and the Worker's log says `audit_not_written`.

## Secrets, and how to change each one

None is in the code or the repo. `.dev.vars` and `.env*` are ignored by git.

| Secret | What it does | How to change it | What happens |
| --- | --- | --- | --- |
| `BETTER_AUTH_SECRET` | Protects sessions and the stored keys that sign tokens | Make a new value, run `npx cf workers secrets update BETTER_AUTH_SECRET --worker learn-mcp-step-20`, then empty the `jwks` table, because the old keys can't be read with a new secret | Everyone signs in again |
| `CONFIRMATION_KEY` | Seals confirmations | The same command with its name | Questions open at that moment have to be asked again. Nothing else |
| `STRIPE_SECRET_KEY` | Opens payment pages and reads subscriptions, in test mode | Roll it in Stripe, then the same command with its name | `change_plan` says "try again" until the new one is in |
| `STRIPE_WEBHOOK_SECRET` | Proves that a message is from Stripe | Roll it in Stripe under Webhooks, then the same command | Stripe sends refused messages again for up to 3 days |
| `stockroom_connector` password | The server's way into Neon | `npm run db:connector-password:prod`, then update that Hyperdrive config | A short interruption for that database |
| `neondb_owner` password | Migrations only. The Worker never has it | Reset it in the Neon console, then change `.env.production` | None for users |
| Webhook secrets | Sign what we send to a subscriber | The client makes it: it subscribes again with a new one | None for others |

If one leaks: change it first, then look in the audit log and in Cloudflare's logs for what was done with it. Deleting the commit isn't enough.

## What is left

- **The two-call way depends on the model.** In an app without forms, a model that was steered could send the token back without asking. What remains is the app's own approval of each call, the scope, the role and the audit log. That is why an app with forms can't use a token at all.
- **Marked text is still text.** No marking stops every injection. The design assumes that one gets through and limits what it can do.
- **A steered model can still misuse reading.** It can tell the user something false, or put what it read into another connector of the same chat. This server can't see that.
- **The request limit isn't exact.** Cloudflare counts it for each location. The limit on changes is exact.
- **A call counts even if the answer never arrives.** The server can't know that the connection broke after it answered.
- **Two Stripe messages from the same second** are applied in the order they arrive.
- **One admin can invite and remove alone.** There is no second approver.
- **The owner of the database can still change the audit log.** For a client who needs more, copy it to storage outside the database.
