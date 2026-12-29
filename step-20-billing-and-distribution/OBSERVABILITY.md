# Where to look when something breaks

Every tool call leaves three things, tied together by its **request ID**:

| What | Where | Holds | Kept |
| --- | --- | --- | --- |
| A log line, `tool_call` | Workers Logs | tool, company ID, user ID, how it ended, `ms`, the error's name and code | A few days, for us |
| A trace | Workers traces | The time each part took: tool, database, queue, workflow | A few days, for us |
| An audit line | `audit_log` in the company's database | tool, user, how it ended | For good, for the company's admins (`list_audit_log`) |

None of them holds the input, the answer, a name, an email, SQL parameters, a token or an error's message.

## How a call ends

`ok`, `asked` (it stopped to ask the user), `refused` (a mistake in the input), `forbidden` (the role isn't enough), `no_scope` (the app lacks the right), `limited` (too many changes, or the plan's calls are used up), `failed` (something broke). Only `failed` is logged as an error: the others are the server doing its job.

## Start here

| What the user says | Look for | Then |
| --- | --- | --- |
| "It says it couldn't reach the data" | `tool_call` with `outcome: failed` | `error` and `code` say what broke. `DatabaseUnavailableError`: Neon was asleep or slow, so look for `db_connect_error` or `db_unavailable` beside it |
| "It is slow" | The trace of that call | `db transaction`: how long, and how many `db.queries`. If the time is before it, it is sign-in or the company lookup |
| "I can't do this any more" | `forbidden` or `no_scope` | The role was changed, or the app was connected without that right |
| "My import is stuck" | `import_retry`, `import_gave_up` | The span `queue handle import` shows the try. After 5 tries the rows go to the dead-letter queue and are marked failed |
| "My report never finished" | `report_*`, `run_not_stopped` | Workflows in the dashboard shows which step it waits in |
| "I wasn't told about an order" | `event_fan_out`, then `event_delivery` | `subscriptions: 0`: nobody subscribed. Otherwise `result` says what the receiver answered |
| "I paid, and I'm still on Free" | `stripe_event`, `stripe_failed` | No line: Stripe hasn't sent it, so look at Webhooks in Stripe. `not yet`: it comes again. `unknown`: that payment page isn't ours |
| "The payment page doesn't open" | `stripe_page_failed` | `code`: `not_a_test_key` means that the secret is missing or wrong |
| "It says our calls are used up" | `tool_call` with `limited` | Compare with `get_my_plan`. `usage_not_given_back`: failed calls were counted |
| "I see nothing at all" | `db_route` | It names the database the company was sent to |

## Our own spans

Cloudflare makes spans for fetch, KV, D1, queues and Durable Objects by itself. These are ours (`src/observability/spans.ts`):

- `tool <name>`: the whole call, with `app.outcome`
- `db transaction`: with the binding's name, `db.write` and `db.queries`
- `queue send import`, `queue send events`, `queue handle import`, `queue handle event`: with the number of the try
- `workflow start`, `workflow approve`, `workflow answer`

Background work has a trace of its own. Search for the same `app.request_id` to find it from the call that started it.

## What we saw on 27 December 2026

182 tool calls in five hours, from the manual pass and the checks: 172 `ok`, 5 `asked`, 5 `refused` and none `failed`. Time is in milliseconds, for the five tools used most.

| Tool | Calls | Half were faster than | 95% were faster than |
| --- | --- | --- | --- |
| `get_sales_summary` | 46 | 1,478 | 1,611 |
| `list_orders` | 41 | 1,466 | 1,499 |
| `answer_business_question` | 16 | 986 | 2,804 |
| `get_report_status` | 16 | 482 | 1,726 |
| `open_order_form` | 9 | 1,469 | 4,269 |

**Most of the time is distance.** In a trace of a call from Claude, the Worker ran in Virginia (`IAD`) and each database connection took about 200 ms. In a call from ChatGPT it ran in Mumbai (`BOM`), and each took about 1,000 ms, because the databases are in Ohio. A call that connects one after another pays that each time. To make it faster, run the Worker near the database (Smart Placement) or connect fewer times. Step 17 changed neither. Release 1.0.1 of step 18 runs the Worker near the database: see `VERIFICATION.md`.

**A trap:** a query for metrics grouped by tool gave us only the ten largest groups, and all of them were `ok`. It looked as if nothing had been refused. The figures above are counted from the log lines.

Look again with `npx cf o11y telemetry query` (logs, traces, metrics), or watch live with `npx cf observability tail --all`.

## Limits

- `ms` counts waiting (database, queue, model), because a Worker's clock stands still while it computes. CPU time is in the request's own log entry.
- Every request is traced and logged. With much more traffic, lower `headSamplingRate` in `cloudflare.config.ts`; the audit log stays complete.
- Nobody is alerted yet. Someone has to look.
