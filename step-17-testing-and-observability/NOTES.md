# Step 17 notes: Testing, evals and observability

Live server: https://learn-mcp-step-17.learn-mcp-3-a02.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 4.9 · total 4.9 (from the timestamps of the build chat)

The evidence for all four levels is in `VERIFICATION.md`. The boundaries are in `ARCHITECTURE.md`, and where to look when something breaks is in `OBSERVABILITY.md`.

## Setup

Copied from step 16 on 2026-12-27, then renamed to `learn-mcp-step-17`. It has its own D1, KV, three queues, two Hyperdrive configs (caching off), Workflow and secrets in the Cloudflare account `learn-mcp-3`, and a `step-17` branch in each of the two Neon projects. In the new shared branch only, I removed one `tenants` row copied from step 16.

## Why there is no automated eval run

I have no Claude API credits, so I took the free route: a complete manual pass. I typed all 30 prompts of `evals/prompts.json` into Claude and into ChatGPT, and the server's log showed which tools each one called. The script for the automated run is written (`npm run evals`), but I have not run it. Results: `evals/manual-pass.md`.

| | First try | Final |
| --- | --- | --- |
| Claude | 29 of 30 | 30 of 30 |
| ChatGPT | 28 of 30 | 29 of 30 (I declined prompt 16 there) |

## The architecture check, failing on purpose

I had the database driver imported in a tool, `src/tools/orders.ts`. The check stopped with exit code 1, and then the import was removed:

```text
FAIL  1a. Only src/db.ts imports the database driver
src/tools/orders.ts:9:import { Client } from "pg";
Architecture check FAILED. The code or the rule is wrong: a person decides which.
```

Ten planted violations, one for each part of the rules, were all caught.

## What I decided, and why

- **The four architecture rules** in `ARCHITECTURE.md`, and that a rule never changes together with its code.
- **An exact match for the oracle.** A small difference in money can be a real mistake.
- **Playwright for the browser**, because I can run it again in step 18.
- **The sales target is shown in the settings.** Without it, ChatGPT answered "No" to a question it couldn't know the answer to.
- **Both report tools stay**, because both apps chose the right one each time.

## Results

- 587 tests pass, the typecheck has no errors and the architecture check passes.
- Oracle: 11 of 11 match. A case that is wrong on purpose is caught.
- Browser: 12 of 12.
- Live logs, a trace and the metrics are described in `OBSERVABILITY.md`.

Screenshots: `claude.png` (prompt 2, with the chart) and `chatgpt.png` (prompt 15, the order form opens). `ci.png`, `eval-results.png` and `trace.png` show the passing CI run, the eval results and the trace of a tool call from a chat.

## Practice

Practice: 1 D, 2 B, 3 B, 4 C, 5 B, 6 D, 7 A, 8 D, 9 D, 10 D, 11 C, 12 A, 13 B, 14 D, 15 C

## Reflection

**What I learned:** In this step, I learned how important testing and observability are for building a reliable MCP server. I understood the difference between unit tests, integration tests and evals. I also learned how logs, traces and metrics help us find problems. One important lesson was that passing tests is not enough; we also need to check the actual application and verify its business answers.

**What was hard and how I handled it:** The most challenging part was completing 30 manual eval prompts in both Claude and ChatGPT because I did not have Claude API credits. I completed the manual testing and improved the results. I also tested the architecture rules by intentionally adding a database import and confirming that the check caught it. This helped me understand how important clear rules and proper verification are.

**What I want to learn next:** I want to learn more about automated evals, browser testing and tracing. In the next step, I want to focus on deploying my MCP server and testing it properly in Claude and ChatGPT.
