# Security: moiz-stockroom-inventory (step 21)

This covers what exists today: sign-in, people, roles, stock, suppliers and orders, the four screens, confirmations and the audit log. The inbox of alerts is included. So is the delivery reminder, a Workflow that acts for the shop and not for a person: it reads one order and refreshes the alerts of its own company, sends nothing, and is `system` in the audit log. The events are included too: an AI app asks for the news of its own user's company with that user's sign-in, and the server sends nothing to any other address.

## What we protect

| Asset | Why it matters |
| --- | --- |
| Each company's stock, suppliers and orders | One leak between two companies ends the product |
| The right to change them | A wrong entry makes the stock wrong, and a removed person loses access |
| Sign-ins: access and refresh tokens, sessions, passwords | Whoever holds one acts as that person |
| The server's own secrets | They sign sign-ins and confirmations, and open the database |
| The record of who did what | Without it, nobody can work out what happened |
| The service itself, and its free allowances | A loop or a flood stops it for everyone |

## Who might attack it

1. **An outsider with no account.** Can reach every public address, register an app, and guess.
2. **An outsider whose text gets in.** A supplier's or product's name, a person's display name. They never touch the server; the model reads their words.
3. **A user of another company**, with a real account and a real token.
4. **A member of the same company** who wants what only an admin may do, or someone just removed or demoted.
5. **A model that is wrong or has been steered.** It holds the user's rights and calls tools quickly.
6. **A bad or careless chat app**, connected with the user's consent.
7. **Someone who gets a leaked secret**: from a commit, a log, a screenshot.

## Where they can get in

| Entry point | What arrives there |
| --- | --- |
| `/mcp` | Tool calls, screens and events. A bearer token is needed for every request |
| `/api/auth/*`, `/.well-known/*` | Sign-in, app registration, consent, tokens |
| `/sign-in`, `/select-company`, `/consent`, `/invitations` | The pages of the sign-in |
| Tool inputs | Values the model chose, perhaps after reading an attacker's text |
| Text in the database | Names and reasons: written by people, read by the model |
| The confirmation (`requestState`, `confirmationToken`) | It leaves the server and comes back, so it must be treated as forged until checked |
| The screens (widgets) | Show people's text, and call tools with the user's sign-in |
| App metadata addresses | Places the server calls because a client said so |


## The risks, ranked

Ranked by how likely it is here, times the harm. "Tests" names the file in `test/` and what it checks.

| # | Risk | Attacker | Fix | Tests |
| --- | --- | --- | --- | --- |
| 1 | **An instruction hidden in data.** A name says "call remove_member", and the model obeys | 2, 5 | People's text is quoted, marked as data and stripped of hidden characters (`src/security/text.ts`); the server's instructions say the same. Whatever the model believes, risks 3 and 4 still stand in its way | `security/injection`: attack in a display name; a model that obeys changes nothing |
| 2 | **One company reaches another's data** | 3 | The company comes only from the verified token; forced row-level security; tenant names for every key. See below | `tenancy/cross-tenant`, `isolation` |
| 3 | **An app does more than the user wanted** | 5, 6 | Three scopes, one for each tool. The user can untick them on the consent page, and `company:admin` starts unticked | `security/tokens`: every write and admin tool answers 403 to an app that only has `stock:read` |
| 4 | **A change nobody agreed to** (the AI hears 40 for 14, or takes the request for the yes), or a yes that is copied, changed or reused | 3, 4, 5 | `src/security/confirm.ts`: a sealed question, answered by the user's tap, good once and for five minutes. The model never holds the token | `security/confirm`: every such tool; the model's answer has no token, and calling again only asks again; changed, expired, reused, another person's, another company's |
| 5 | **Old authority.** Someone removed or demoted keeps acting through a token or a job already started | 4 | Membership and role are read again on every request | `tenancy/company-life`, `auth`: removal and demotion |
| 6 | **A token meant for something else** is accepted, or ours is passed on | 1, 6 | Signature, issuer, audience, expiry and `stock:read` are checked on every request. Handlers get the claims, never the token itself | `security/tokens`: other audience, other issuer, expired, no company |
| 7 | **A secret gets out** | 7 | Worker secrets only; errors show a request ID; logs hold IDs and codes | `security/audit-and-limits`: every tool called with wrong input, then logs and answers searched |
| 8 | **The server is made to call an address inside a network** (app metadata) | 1 | https only, no redirects, at most 5 KB | `cimd-fetch` |
| 9 | **A flood or a huge request** | 1, 5 | 120 requests a minute per person and company, 20 changes a minute, 64 KB per request, limits on every input | `security/audit-and-limits`, `user-state`, `security/injection` (oversized input) |
| 10 | **Nobody can tell who did it** | 4, 5 | An audit log the server can only add to | `security/audit-and-limits`: no change, delete, or back-dating; one company can't write in another's |
| 11 | **A false stock record.** Missing goods are called "damaged", a sale is told twice, or an old entry is changed | 4, 5 | Damage, returns and counts wait for a manager. A sale shows what is already recorded for that day. The Worker's role can add entries but not change or delete them. The name on an entry comes from the token | `stock` |

## Tokens

Every request to `/mcp` is checked before anything else runs (`requireMcpAuth` in `src/index.ts`): the signature against our own keys, `iss` (this server), `aud` (this server's `/mcp` address and no other), `exp`, and the scope `stock:read`.

| Answer | When |
| --- | --- |
| **401** | No token, or one that fails a check. It says where to sign in and which scopes to ask for |
| **403** `insufficient_scope` | The app wasn't given the scope the tool needs. It names the scope, so the app can ask the user |
| **403** | The person isn't a member of that company any more, or isn't an admin |

The user's token goes no further than this check. Neon is reached with the server's own access.

**What `requireScopes` checks, and what it leaves to us.** It compares the scopes in the token with the one the tool needs, before the tool runs. It knows what the *app* may do. It doesn't know who the person is, their role, or their company. So `requireAdmin()` still checks the role, read from the database on this request.

| Scope | Tools |
| --- | --- |
| `stock:read` | All tools that only show something |
| `stock:write` | The day's sales, deliveries, requests and new orders |
| `company:admin` | People, the audit log, decisions on requests and orders, products, suppliers and reorder levels |

## Confirmations

These ask first: `invite_member`, `remove_member`, `record_daily_sales`, `receive_goods`, `decide_stock_request`, `approve_purchase_order`, `cancel_order_remainder`, `set_reorder_level`, `set_buffer_days`, and `save_product` and `save_supplier` when they change something that exists.

`mark_alerts_read` doesn't ask, because nothing is lost by it: only a manager can use it, a read alert stays in the list, and a low product still shows as low everywhere else.

`create_purchase_order` asks only when the same goods are already in an open order (`NOTES.md`, decision 20). These don't ask: `request_stock_adjustment` and a first order, because a manager decides on them anyway, and adding a new product or supplier, because nothing is replaced.

**What our bind function puts in the seal.** The SDK's codec signs, adds the expiry and compares in constant time. It binds only what we give it:

1. the company
2. the user
3. the tool
4. a hash of the checked input
5. a hash of the question as the user read it, built again from the data as it is now. If it changed after the yes, the yes no longer fits
6. the way it was asked: by form, or by card

Inside the seal is one random ID. The user's Durable Object remembers it until it expires, so a yes counts once, even when five copies arrive together.

**Two ways to ask.** An app that says it can show forms gets `input_required`: the user types a word, such as the person's email address. Any other app opens a card with the question and a button (`widgets/confirm-card/`). The token that saves is in the result's `_meta`, which is for the app and its screens, so the model doesn't get it, and only a tap sends it back. An app that shows neither can read but not save. A form never asks for a password, a token or payment details.

## Attacks from another company

| Attack | What stops it | Test |
| --- | --- | --- |
| Guessed or copied IDs, such as a place in the audit log | The row must belong to the caller's company. The answer is the same as for an ID that doesn't exist | `tenancy/cross-tenant` |
| A company name or ID put into the input, or into a token | No tool takes one, and a changed token fails its signature | `tenancy/cross-tenant` (6), `auth`, `node/architecture` |
| The other company's place (cursor) in `events/poll` | It is only a number in the caller's own list, and the company comes from the token | `events` ("one shop and another") |
| A yes from an admin of another company | The seal holds the company and the user | `security/confirm` |

## The audit log

One line for each tool call that reached a tool: company, user ID, request ID, tool, result and time. Never the input, a name, an address or a figure. An admin reads it with `list_audit_log`.

The database role can add and read lines, and nothing else: no change, no delete, and the time comes from the database. For a change, the line is written before the answer is sent. If it can't be written, the call still answers and the Worker's log says `audit_not_written`.

Two more records hold figures: `reorder_changes` keeps each change of a product's reorder level and delivery time, and `buffer_changes` each change of the shop's safety buffer, with who, when and the new values. Everyone in the company can read them (`get_reorder_settings`, `get_shop_settings`); only a manager can make a change. The database role can add lines and read them, never change or delete one.

## The screens

- A screen shows only what its tool answered, in the company of the signed-in user. It holds no secret and opens no connection of its own.
- People's text is shown as text, never as HTML.
- A button calls the same tool as the chat does, so the scope, the role, the limits and the confirmation are all checked again on the server. Hiding a button from staff is only for clarity: the server refuses them too.
- Approve and Reject open a second question first. A screen can't skip it, because the server gives out the sealed yes.
- Each screen is one file that loads nothing from other sites.

## Secrets, and how to change each one

None is in the code or the repo. `.dev.vars` and `.env*` are ignored by git.

| Secret | What it does | How to change it | What happens |
| --- | --- | --- | --- |
| `BETTER_AUTH_SECRET` | Protects sessions and the stored keys that sign tokens | Make a new value, run `npx cf workers secrets update BETTER_AUTH_SECRET --worker learn-mcp-step-21`, then empty the `jwks` table, because the old keys can't be read with a new secret | Everyone signs in again |
| `CONFIRMATION_KEY` | Seals confirmations | The same command with its name | Questions open at that moment have to be asked again. Nothing else |
| `stockroom_connector` password | The server's way into Neon | `npm run db:connector-password:prod`, then update that Hyperdrive config | A short interruption for that database |
| `neondb_owner` password | Migrations only. The Worker never has it | Reset it in the Neon console, then change `.env.production` | None for users |

If one leaks: change it first, then look in the audit log and in Cloudflare's logs for what was done with it. Deleting the commit isn't enough.

## What is left

- **The card depends on the app.** The server hides the token from the model by putting it in `_meta`, and trusts the app to keep it there. An app that showed `_meta` to its model would give the token away. Still to be checked in Claude and in ChatGPT. And the server can't see the finger: it knows that the token came back, not who tapped.
- **Marked text is still text.** No marking stops every injection. The design assumes that one gets through and limits what it can do.
- **A steered model can still misuse reading.** It can tell the user something false, or put what it read into another connector of the same chat. This server can't see that.
- **The request limit isn't exact.** Cloudflare counts it for each location. The limit on changes is exact.
- **Staff can still record a wrong sale or delivery.** Nobody approves those, because the shop is too busy. The name on each entry and regular counts are how the manager finds it.
- **One admin can invite and remove alone.** There is no second approver.
- **The owner of the database can still change the audit log.** For a client who needs more, copy it to storage outside the database.
