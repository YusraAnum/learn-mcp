# Step 13 notes: Durable jobs with Cloudflare Workflows

Live server: https://learn-mcp-step-13.learn-mcp-2.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 1.3 · total 1.3 (from the timestamps of the build chat, breaks over 30 minutes left out)

## Setup

Copied from step 12 on 2026-12-26, then renamed to `learn-mcp-step-13`. One new migration, `0013_reports.sql`.

- Its own `step-13` Neon branches (from `step-12`) in both projects, D1 `learn-mcp-step-13-auth`, KV `learn-mcp-step-13-settings`, two queues, two Hyperdrive configs (caching off) and the Workflow `learn-mcp-step-13-sales-report`.
- In the new shared branch only, I removed one `tenants` row copied from step 12, because that company doesn't exist in this step.

## Workflows in plain words

- **Durable execution:** a job is written as named steps, and Cloudflare saves the result of each finished step. After a crash or a redeploy the job starts from the top, but finished steps give back their saved result instead of running again.
- **Step (`step.do`):** one piece of work with its own retries. Here: 5 retries, after 10, 20, 40, 80 and 160 seconds.
- **`step.sleep`:** waits for a time. This job doesn't need it.
- **`step.waitForEvent`:** waits for a message from outside, here an admin's approval.
- **While it waits,** the run leaves memory and uses no CPU. It doesn't count toward the free plan's 100 runs at once.

## What I built

| Step of the run | What Cloudflare saves | Why it is safe to repeat |
| --- | --- | --- |
| find the newest order | one order number | only reads |
| read page 1, 2, … (500 orders each) | totals by month, product ID and customer ID | reads the same fixed range again |
| add up the pages | the year's totals | arithmetic on saved results |
| save the report | nothing | one transaction, only if the report is still "building" |
| wait for approval (3 days) | the approver's envelope | – |
| publish | whether it was refused | one transaction, only if the report is still "waiting" |

| Tool | Who | What it does |
| --- | --- | --- |
| `start_sales_report` | any member | Records the report, starts the run, returns its ID at once |
| `get_report_status` | any member | State, current step, any error, and the figures once ready |
| `approve_report` | admins | Sends the approval event to the run |

## Decisions

- **The run ID is the report ID**, so one report can never have two runs.
- **The state is kept in Neon too.** Cloudflare forgets a finished run after 3 days on the free plan, and row-level security protects the table, not the run.
- **Rights are checked again in every step**, and right before publishing for both the approver and the person who started it. That check and the publishing are one step, so nothing can come between them.
- **Orders added while a report is being built stay out of it**, so its pages belong together.
- **One unfinished report per company and year.** Asking again returns the same one.
- **If a run dies,** the status says so after a minute and the year can be started again.
- **The saved steps hold IDs and totals, no names.** Names are looked up when the report is saved.
- **Workflow, queue or Durable Object?** One job with ordered steps and a wait: a Workflow. Many separate pieces: a queue (step 12). Small exact state per user: a Durable Object (step 11).

## Limits

- A draft that nobody approves blocks a new report for that year until it expires after 3 days. There is no reject tool.
- An admin may approve a report they started themselves.
- Free plan: 1,024 steps in a run, 10 ms of CPU per step, 1 MiB per saved result. Postgres does the adding up, so a page costs little CPU.

## Watching runs

```powershell
npx cf workflows instances list --workflow-name learn-mcp-step-13-sales-report
npx cf workflows instances get <run ID> --workflow-name learn-mcp-step-13-sales-report
```

A failed step and its retries are tested in `test/reports.test.ts`: the test makes a step fail twice, and the report is still finished.

## Tests

- 398 tests pass and the typecheck has no errors.
- An approver demoted or removed, or a starter removed, between approval and publishing: refused, and not published.
- The totals are the same in 1 page or in many, and equal a plain count of the table.
- A step that fails twice is tried again. One that always fails ends the report as failed, with nothing published.
- Another company can't see, approve or write a report, even with changed IDs.
- Four planted bugs, one at a time in a copy: no role check before publishing, no check of the starter, no check of the approver's company, and late orders let in. Each failed a test.
- **Found while testing:** a run whose report wasn't in its company waited for an approval anyway. Now it stops at its first step.
- **Found in the last review:** a full page of orders without any lines would have ended the report early, and if another report for the year finished at the very moment of a new request, a run could start without a report. Both are fixed, and each has a test.
- **Found because an older test failed now and then:** `slow_movers` and `inactive_customers` could pass the 3 second database limit for a company that joined after Postgres last counted its rows. Postgres expected almost no rows and repeated a whole join for every product or customer. I could repeat it on purpose. One word, `MATERIALIZED`, makes it work the join out once: from about 3 seconds to under 0.4. `test/new-company-speed.test.ts` covers it by counting the rows a query reads, because times change with how busy the computer is. I made `compare_designs` do the same. Steps 5 to 12 have the same query and I left them as they are.

## Live tests

On 2026-12-26, version `4be19a6a`. The fixes from the last review went live afterwards as version `27fa5526`; sign-in, `get_report_status` and `slow_movers` were checked again, the reports were not run again. Alice (shared database) used Claude, Bob (own database) used ChatGPT. Both companies have the same sample data, so their figures are the same.

| Test | Alice in Claude | Bob in ChatGPT |
| --- | --- | --- |
| Run ID | `228642bb-4019-412f-af9a-e309033a1610` | `91891300-ea93-4cb9-bd59-b1bded081ada` |
| 2026 draft | 452 orders, 4,072 units, 30,516.40 | the same |
| After the approval | published | published |
| Where the report is | only in the shared database | only in the enterprise database |
| Asking for the other company's run ID | "Your company has no report with that run ID" | the same |

- Starting the 2026 report a second time returned the same run ID.
- Without a sign-in, or with a made-up token, the server answers 401.
- Both runs show as complete in Cloudflare.
- Retries, the 3 day timeout and losing a role before publishing were proved by the tests, not live.

Screenshots: `claude.png`, `chatgpt.png` (each joins several screenshots of one chat).

## Practice

Practice: 1 C, 2 B, 3 A, 4 D, 5 B, 6 B, 7 A, 8 C, 9 D, 10 C, 11 C, 12 A, 13 D, 14 B, 15 D

Project defence: step 13 doesn't end a milestone, so no video here.

## Reflection

- **What I learned:** In this step, I learned how Cloudflare Workflows handle long-running jobs through durable execution. I understood how steps, retries, sleep, and approval events work. I also learned how to start a workflow, track its progress using a run ID, and protect reports through tenant isolation and permission checks.
- **What was hard and how I got past it:** The most challenging part was understanding how workflow steps resume after failures and how approval works securely. I also had to carefully test tenant isolation, retries, and user permissions. I got through these challenges by reviewing the implementation, running tests, checking errors, and fixing the issues one by one.
- **What I will learn next on my own:** Next, I want to understand MCP Tasks in more depth and learn how they build on durable workflows to manage long-running tasks in a standard way across AI clients.
