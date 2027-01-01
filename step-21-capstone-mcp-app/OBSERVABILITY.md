# Where to look when something breaks

Every tool call leaves three things, tied together by its **request ID**:

| What | Where | Holds | Kept |
| --- | --- | --- | --- |
| A log line, `tool_call` | Workers Logs | tool, company ID, user ID, how it ended, `ms`, the error's name and code | A few days, for us |
| A trace | Workers traces | The time each part took: tool, database | A few days, for us |
| An audit line | `audit_log` in the company's database | tool, user, how it ended | For good, for the company's admins (`list_audit_log`) |

None of them holds the input, the answer, a name, an email, SQL parameters, a token or an error's message.

## How a call ends

`ok`, `asked` (it stopped to ask the user), `refused` (a mistake in the input), `forbidden` (the role isn't enough), `no_scope` (the app lacks the right), `limited` (too many changes in a minute), `failed` (something broke). Only `failed` is logged as an error: the others are the server doing its job.

## Start here

| What the user says | Look for | Then |
| --- | --- | --- |
| "It says it couldn't reach the data" | `tool_call` with `outcome: failed` | `error` and `code` say what broke. `DatabaseUnavailableError`: Neon was asleep or slow, so look for `db_connect_error` or `db_unavailable` beside it |
| "It is slow" | The trace of that call | `db transaction`: how long, and how many `db.queries`. If the time is before it, it is sign-in or the company lookup |
| "I can't do this any more" | `forbidden` or `no_scope` | The role was changed, or the app was connected without that right |
| "I see nothing at all" | `db_route` | It names the database the company was sent to |

## Our own spans

Cloudflare makes spans for fetch, D1 and Durable Objects by itself. These are ours (`src/observability/spans.ts`):

- `tool <name>`: the whole call, with `app.outcome`
- `db transaction`: with the binding's name, `db.write` and `db.queries`

## Measured

Nothing yet: this server isn't deployed.

Look again with `npx cf o11y telemetry query` (logs, traces, metrics), or watch live with `npx cf observability tail --all`.

## Limits

- `ms` counts waiting (for the database), because a Worker's clock stands still while it computes. CPU time is in the request's own log entry.
- Every request is traced and logged. With much more traffic, lower `headSamplingRate` in `cloudflare.config.ts`; the audit log stays complete.
- Nobody is alerted yet. Someone has to look.
