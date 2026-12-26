# Step 12 notes: Background work with Queues

Live server: https://learn-mcp-step-12.learn-mcp-2.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 1.0 · total 1.0 (from the timestamps of the build chat, breaks over 30 minutes left out)

## Setup

Copied from step 11 on 2026-12-26, then renamed to `learn-mcp-step-12`. One new migration, `0012_imports.sql`.

| Resource | Value |
| --- | --- |
| Cloudflare account | `learn-mcp-2`, as in step 11 |
| Sign-in database (D1) `learn-mcp-step-12-auth` | `77177650-aa20-4eed-8ac3-2977a150b4f7`, both auth migrations applied |
| Settings cache (KV) `learn-mcp-step-12-settings` | `372b2e0fce794f08a21fbd4f53b8e1e0` |
| Queue `learn-mcp-step-12-order-imports` | `70936a34568d400abe54a2af6801347b` |
| Dead-letter queue `learn-mcp-step-12-order-imports-dlq` | `eb20b3efc706408db305f2addaa06aa3` |
| Neon `learn-mcp-2` | `step-12` (`br-round-lake-bnc7i2kj`), from `step-11`, auto-delete off |
| Neon `stockroom-enterprise` | `step-12` (`br-winter-meadow-bna8kdc8`), from `step-11` |
| Hyperdrive `learn-mcp-step-12` | `c77ad80a47cd4fc895a331c7d8aa84b9`, as `stockroom_connector`, caching off |
| Hyperdrive `learn-mcp-step-12-enterprise` | `a43e3193a7cc43048394e73f7d94cbee`, as `stockroom_connector`, caching off |

The new shared branch came with step 11's `tenants` row for the enterprise company. I removed that copy, because one enterprise database holds one company. Step 11's own branch was not touched.

## Queues in plain words

- **Producer:** the code that puts a message on the queue. Here, `bulk_import_orders`.
- **Consumer:** the code Cloudflare calls with waiting messages. Here, `queue()` in the same Worker.
- **Batch:** several messages handed over in one call. Each is still confirmed or retried alone.
- **At-least-once delivery:** a message is never silently lost, but it can arrive twice. So saving it twice must do nothing the second time.
- **Retry:** the message comes back later, here after 30 s, 1 min, 2 min and 4 min.
- **Dead-letter queue:** where a message goes after its last retry, so its rows can be reported as failed.

## What I built

| Part | What it does |
| --- | --- |
| `bulk_import_orders` | Admins only. Checks the header and size (500 rows, 60 KB), records the import, sends 50 rows per message, answers at once with an import ID |
| The consumer (`src/imports/consumer.ts`) | Checks the person's membership and role again for **every message**, then saves good rows and records bad ones with a reason, in one transaction |
| The dead-letter consumer | Marks rows that were never settled as failed, so the import finishes. It writes no orders |
| `get_import_status` | Rows saved, failed (grouped by reason) and waiting. Only the user's own imports |

| Queue setting | Value | Why |
| --- | --- | --- |
| Batch size | 5 messages (250 rows) | Little work per call |
| Batch timeout | 2 seconds | Someone is watching the status |
| Concurrency | 2 | An import can't flood Neon |
| Retries | 4, then the dead-letter queue | About 8 minutes, enough for a database to wake up |

## Decisions

- **No row is saved twice.** The import ID and row number are on the order, unique in a company. Messages of one import also take turns, so a copy finds its rows already done.
- **There is no "rows done" counter.** The status counts the orders and failures themselves, so a repeated message can't count twice.
- **Retried:** a database that is down or slow, or an unexpected error. **Not retried:** a bad row, a person who lost the right to import, an import that isn't theirs, a message that isn't ours. Those would be just as wrong next time.
- **A refused import keeps the rows already saved** and says how many were not imported.
- **The same file sent again within a day starts nothing new**, because a model may repeat a call.
- **The price comes from the file**, unlike `create_order`: an old order keeps what the customer paid then.
- **Queue or something else?** A queue fits many separate pieces of work. A Workflow (step 13) fits one job with ordered steps. `waitUntil` has no retries, so an import could be lost.

## Limits

- One row is one order with one product.
- The CSV goes through the model as text, so it must be small. For large files, the user would upload to R2 with a short-lived link, under `org:<orgId>:`, and the message would carry only the file's name.
- The free plan keeps a waiting message for 24 hours and allows 10,000 queue operations a day (about 3 per message).

## Tests

- 357 tests pass and the typecheck has no errors.
- A message delivered several times at once saves each row once.
- Someone removed, and someone demoted, half way: the first 50 rows stay, the other 70 are refused with a reason.
- Changed IDs in a message can't reach another company's import.
- Four planted bugs, one at a time in a copy: the role check removed, saved rows not skipped, no taking turns, and the status not limited to its user. My first tests missed the last two, so I made them stricter. Now each bug fails at least one test.
- **Found in the last review:** one row with a hidden character in the product name made the database refuse the whole message, so its good rows failed too. Now only that row fails, and a test covers it.

## Live tests

On 2026-12-26, version `9ab78674`. The fix from the last review went live afterwards as version `070cc84f`; sign-in and `get_import_status` were checked again, the import was not repeated. Alice (shared database) used Claude, Bob (own database) used ChatGPT. Both sent the same file, [samples/orders-with-mistakes.csv](samples/orders-with-mistakes.csv).

| Test | Alice in Claude | Bob in ChatGPT |
| --- | --- | --- |
| Import | `875cd988-f724-44ac-ba2c-f7ab57541acb` | `cf067d48-bb93-4703-8ced-a73b2d1d4e3c` |
| Rows | 8: 4 saved, 4 failed | 8: 4 saved, 4 failed |
| Failed rows | 5 (date), 6 (customer), 7 (product), 8 (quantity) | the same |
| Where the orders are | only in the shared database | only in the enterprise database |
| No sign-in, or a made-up token | 401 | 401 |

- Alice asked for the status of Bob's import ID and got "You have no import with that ID".
- After both imports, the queue and the dead-letter queue were empty (`npx cf queues metrics get`).
- Removing or demoting someone during an import, repeated messages and the dead-letter queue were proved by the tests, not live.

Screenshots: `claude.png`, `chatgpt.png`.

## Practice

Practice: 1 B, 2 D, 3 A, 4 C, 5 D, 6 B, 7 A, 8 C, 9 D, 10 A, 11 B, 12 A, 13 B, 14 D, 15 C

Project defence: step 12 doesn't end a milestone, so no video here.

## Reflection

- **What I learned:** I learned how Cloudflare Queues handle background tasks and how producers, consumers, retries and dead-letter queues work together. I also understood the importance of idempotency, tenant isolation and checking user permissions before processing each batch. Testing the same import in Claude and ChatGPT helped me understand how the complete system works in real situations.
- **What was hard and how I got past it:** The most challenging part was handling repeated messages without creating duplicate orders and making sure one company's data could not reach another company. My initial tests missed a few issues, especially around message processing and user-specific import status. I improved the tests by deliberately introducing bugs and checking whether they were caught. I also tested both shared and enterprise databases with Claude and ChatGPT.
- **What I will learn next on my own:** In Step 13, I want to understand Cloudflare Workflows, how durable background jobs work, and how they are different from Queues. I will try to implement and test everything myself so I can become more confident working with these tools.
