# Step 14 notes: Long-running work with Tasks

Live server: https://learn-mcp-step-14.learn-mcp-2.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 1.3 · total 1.3 (from the timestamps of the build chat, breaks over 30 minutes left out)

## Setup

Copied from step 13 on 2026-12-26, then renamed to `learn-mcp-step-14`. One new migration, `0014_report_tasks.sql`: a report now covers any range of dates.

- Its own `step-14` Neon branches (from `step-13`) in both projects, D1 `learn-mcp-step-14-auth`, KV `learn-mcp-step-14-settings`, two queues, two Hyperdrive configs (caching off) and the Workflow `learn-mcp-step-14-sales-report`.
- In the new shared branch only, I removed one `tenants` row copied from step 13, because that company doesn't exist in this step.

## Client support (checked 2026-12-26)

- The [official support table](https://modelcontextprotocol.io/extensions/client-matrix) lists **no** Tasks support for Claude (web, Desktop, Code) or ChatGPT.
- The step's README says Anthropic announced Tasks in Claude and Claude Code on 24 November 2026.
- What I saw: on 2026-12-26, Claude (Desktop app, Code tab) got the plain first status, not a task, even for a report of two months. ChatGPT showed the same screen with the run ID. So in both, the report was followed with the screen and `get_report_status`. The task methods themselves are proven by the tests, not in a live client.
- So the server doesn't guess. It reads what the client declares on each request, and gives a task only to one that declares `io.modelcontextprotocol/tasks`.

## How a task maps to the Workflow

The task ID, the report ID and the Workflow run ID are the same ID.

| Report in Neon | Task status |
| --- | --- |
| building | `working`, with the current step as the message |
| waiting for its size to be confirmed | `input_required`, with a form |
| has its figures (draft or published) | `completed`, with the report as the result |
| failed | `failed`, with a JSON-RPC error |
| cancelled, refused, or nobody answered | `cancelled`, with the reason |

A finished task never changes again. An admin's approval is a decision about the finished report, so it isn't part of the task.

## What I built

| Piece | What it does |
| --- | --- |
| `generate_sales_report` | Starts a report for any dates. Returns a task, or the first status if the client has no Tasks |
| `tasks/get` | Reads the status, the question, or the finished report |
| `tasks/update` | Takes the answer to the question. Only from the person who started it |
| `tasks/cancel` | Marks the report cancelled, then terminates the Workflow run |
| `continue_or_cancel_report` | The same two decisions for clients without Tasks, and for the buttons on the screen |
| `start_sales_report`, `get_report_status`, `approve_report` | Still work as in step 13 |
| `TaskStatus` screen | Shows the steps, the question, and then the report |

## Decisions

- **More than a year is asked first.** The run counts the orders, asks, and waits with `step.waitForEvent` for up to 3 days. No, declining, or closing the form cancels it.
- **Rights are checked when the answer arrives**, by the server and again by the run. Someone removed in between gets their task cancelled. If they never answer, the run notices within an hour.
- **Cancelling writes to the table first, then stops the run.** After that, no step can save or publish anything, even if stopping the run fails.
- **A client that can't show a form** doesn't get a task for a long report, because it could never answer.
- **`generate_sales_report` has no output schema**, because a task handle isn't a tool result.
- **The SDK has no server side for Tasks yet**, so the three methods are registered by hand in `src/tasks/index.ts`. It adds an empty `content` to the task handle; `resultType: "task"` tells them apart.

## Limits

- No push notifications: clients ask with `tasks/get`.
- The screen stops asking by itself after 200 checks, and then shows a "Check again" button.
- A report covers at most 10 years.

## Tests

- 419 tests pass, the search eval passes (10/10 found, 2/2 abstained), and the typecheck has no errors. Task answers are checked with the extension's own official schemas (`@modelcontextprotocol/ext-tasks`, used only in tests).
- A task ID from another company: refused by `tasks/get`, `tasks/update` and `tasks/cancel`, with the same answer as an ID that doesn't exist.
- Cancelling a task terminates its Workflow run.
- The person who started it removed while it waits in `input_required`: cancelled, and no order is read.
- Five bugs planted on purpose (anyone may answer, cancel without stopping the run, no capability check, the run trusting any answer, the run ignoring a removal) made six tests fail.

## Live results (2026-12-26)

| Test | Result |
| --- | --- |
| Alice (Claude): report of 18 months | asked first: 444 orders; built after "Build it" |
| Its revenue against `get_sales_summary` | 29,977.50 both ways |
| Alice: a second long report, "Cancel report" | cancelled; Cloudflare shows the run as `terminated` |
| Bob (ChatGPT): the same report in his own company | asked, built, saved only in his dedicated database |
| Bob asks for Alice's run ID, and Alice for Bob's | "Your company has no report with that run ID" |
| No token, or a false one | 401 |

Screenshots: `claude.png` (the question), `claude-report.png`, `claude-cancelled.png`, `chatgpt.png` (the question), `chatgpt-report.png` (the report, and Alice's ID refused).

## Practice

Practice: 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 C, 8 B, 9 D, 10 A, 11 C, 12 B, 13 A, 14 D, 15 C

Project defence: step 14 doesn't end a milestone, so no video here.

## Reflection

This step was interesting for me because I learned how to manage tasks that cannot be completed in a single tool call. I understood how a task can continue running, wait for a user's response, or be cancelled.

The biggest challenge for me was handling user permissions while a task was still running or waiting for confirmation. I wanted to make sure that if a user's access was removed, the task would stop safely and no report data would be saved or published afterward. The automated tests also checked what happens when a user's access is removed while a task is waiting. This helped me understand why permissions must be checked again before a task continues.

After completing the checklist, I also explored things on my own. I tried different situations, such as cancelling a report and checking whether one company could access another company's task. I also compared how the server behaved with different clients, including Claude Desktop and ChatGPT. This helped me understand that a feature can be supported by the server but not fully supported by every client.

One thing I learned is that passing the normal test is not enough. We also need to test what happens when something goes wrong. I was happy to see all 419 tests pass, especially after testing different failure situations.

Overall, this step improved my understanding of MCP Tasks, Cloudflare Workflows, permissions, and long-running processes. It also encouraged me to explore beyond the checklist instead of simply following the given instructions.

What I want to learn next: I want to explore how to build an MCP client that fully supports Tasks, including interactive forms and task updates, so I can understand and test the complete Tasks experience myself.
