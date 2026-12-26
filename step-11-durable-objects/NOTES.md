# Step 11 notes: Per-user state with Durable Objects

Live server: https://learn-mcp-step-11.learn-mcp-2.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 1.5 · total 1.5 (from the timestamps of the build chat, breaks over 30 minutes left out)

## Setup

Copied from step 10 on 2026-12-26, then renamed to `learn-mcp-step-11`.

| Resource | Value |
| --- | --- |
| Cloudflare account | `learn-mcp-2`, a second free account under the same login (below) |
| Sign-in database (D1) `learn-mcp-step-11-auth` | `e55e3e58-6645-4d0e-8ec3-20364d48db7c`, both auth migrations applied |
| Settings cache (KV) `learn-mcp-step-11-settings` | `90a27f9fdbd645fc885aea221d87eb66` |
| Neon `learn-mcp-2` | `step-11` (`br-odd-mud-bnq9qsqc`), from `step-10`, auto-delete off |
| Neon `stockroom-enterprise` | `step-11` (`br-twilight-rain-bnmobsln`), from `step-10` |
| Hyperdrive `learn-mcp-step-11` | `779f1f76b8be44859c41c37d6c31931e`, to `learn-mcp-2` / `step-11`, as `stockroom_connector`, caching off |
| Hyperdrive `learn-mcp-step-11-enterprise` | `7904f2ecb14c40e9829605be17b03cce`, to `stockroom-enterprise` / `step-11`, as `stockroom_connector`, caching off |

- `compatibilityDate` stays at `2026-12-17`, the newest the installed local runtime supports.
- One new migration, `0011_order_draft_id.sql`.
- **Why a second Cloudflare account:** the free plan allows 10 Hyperdrive configs, steps 6 to 10 use 9, and each step needs two. Steps 5 to 10 may still be graded, so I deleted nothing. Cloudflare lets one login have more free accounts, and `docs/costs-and-cleanup.md` suggests a second one for the D1 limit. The `cf` profile `learn-mcp-2` is tied to this step's folder only, so the older steps still deploy to the first account.

## Durable Objects in plain words

- **Naming:** an object is found by its name. The same name always reaches the same single object, anywhere in the world.
- **Storage:** each object has its own small SQLite database that no other object can read.
- **Consistency:** the object runs in one place, and a method that reads and then writes without waiting in between can't be interrupted. So two calls at the same moment can't both see "19 so far".
- **Alarms:** an object can ask to be woken at a time. When no requests arrive, it leaves memory and costs nothing to keep running; its storage stays, and the alarm still wakes it.

**The server is still stateless.** `createMcpHandler` builds a new server for each request and keeps no session. The old `McpAgent` class made one object per MCP *session*: a new chat was a new object with none of the old state, and the same user had many. Here the object belongs to the *user in a company*, so a draft started in Claude can be finished in ChatGPT.

## What I built

`UserState` (`src/state/user-state.ts`), one per user per company:

| Part | Rule |
| --- | --- |
| Draft order | One per user, up to 20 products. Prices are never stored in it; they come from the catalog when it is shown and when it is submitted |
| Rate limit | 20 writes in any 60 seconds, for all nine write tools together. Checked first, before the role |
| Alarm | Removes a draft 24 hours after its last change, then empties the object |

New tools: `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`.

**Why the name comes from the token:** the name decides whose draft opens. If a tool took it as input, anyone could type another user's name. The company is in it because one person can work in two companies.

## Decisions

- **The last 20 times are kept, not a counter that restarts each minute.** With a counter, 20 calls just before the restart and 20 just after would all pass.
- **Submitting twice saves once.** Each version of a draft has an ID that is saved on the order (`orders.draft_id`, unique in a company). If the answer is lost and the draft is submitted again unchanged, the first order comes back. If the draft was *changed* after a lost answer, it counts as a new order, so check `list_orders` first.
- **The draft is cleared only after the order is saved**, and only if it is still the version that was saved.
- **Cloudflare's rate limiting binding** is simpler, but its counts are approximate and kept per location, so it can't promise "20".
- **When not to use a Durable Object:** orders and customers belong in Neon, where they can be searched and joined. Settings that may be a minute old belong in KV.

## Tests

323 of 323 pass and the typecheck has no errors.

- 50 truly simultaneous writes: exactly 20 pass. The same through the real server with 30 calls.
- Every tool marked as a write is refused over the limit, found from the tool list, so a new one can't be forgotten.
- 10 additions at once: none lost. 4 submits at once: one order.
- Three planted bugs, one at a time in a copy: the company left out of the object's name (2 tests failed), the draft ID not saved (4 orders instead of 1), one write tool without the limit (named by the test).

## Live tests

On 2026-12-26, version `972d05b0`. Alice (shared database) used Claude, Bob (own database) used ChatGPT.

| Test | Alice in Claude | Bob in ChatGPT |
| --- | --- | --- |
| Draft built over three messages | 60.00, then 163.10, then 180.90 | 37.50, then 61.90, then 75.50 |
| Submitted | `SO-2026-0453`, once, in the shared database | `SO-2026-0453`, once, in the enterprise database |
| Draft after submitting | empty | cleared, as `submit_draft` reported |
| Rate limit | 40 calls: 35 passed, 5 refused, the first refusal at call 21 | 24 calls: 20 passed, calls 21 to 24 refused |
| No sign-in, or a made-up token | 401 | 401 |

- Both orders have the same number because each company counts its own.
- **Claude sent its "parallel" calls one after another**, 2 to 3 seconds apart. Old calls left the 60 seconds along the way, so more than 20 passed in total. The simultaneous case is proved by the tests.
- **ChatGPT first refused to send 40 calls at once, then stopped itself after 20**, one short of the limit. Two runs in one message, 18 and then 6, passed it.
- `npx cf durable-objects namespaces list` shows `learn-mcp-step-11_UserState`, with SQLite storage.

Screenshots: `claude.png`, `chatgpt.png`.

## Practice

Practice: 1 A, 2 D, 3 B, 4 C, 5 B, 6 D, 7 A, 8 B, 9 C, 10 C, 11 D, 12 B, 13 A, 14 C, 15 D

Project defence: step 11 doesn't end a milestone, so no video here.

## Reflection

- **What I learned:** I learned how Durable Objects maintain separate and consistent state for each user. I also understood how to manage draft orders, prevent duplicate submissions, apply exact rate limits and use alarms for automatic cleanup.
- **What was hard and how I got past it:** The most challenging part was testing simultaneous requests and making sure the rate limit worked correctly in both Claude and ChatGPT. I also faced some differences in how both clients handled parallel calls. I worked through these issues by running multiple tests, checking the results and fixing the problems one by one.
- **What I will learn next on my own:** I want to explore Durable Objects more deeply, especially how they handle concurrency, storage and communication between different users and companies. I also want to improve my understanding of reliable MCP server development.
