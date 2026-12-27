# Verification: Stockroom sales server, step 18, release 1.0.1, 28 December 2026

For commit `0569b2f`, "run the server next to its database (1.0.1)". What came after it is notes and screenshots only, and those start no release.

| | Staging | Production |
| --- | --- | --- |
| Server | https://learn-mcp-step-18-staging.learn-mcp-3-a02.workers.dev/mcp | https://learn-mcp-step-18.learn-mcp-3-a02.workers.dev/mcp |
| Release 1.0.1 | `14bb7ffb-dcf0-4470-bb3c-c5d9e1fc6a09` | `056d019c-bc83-4a0f-aa35-9867d393140f` |
| Release 1.0.0 (commit `6e747a4`) | `4c2d3fdd-ae39-4aaa-b7c3-1feceee99bab` | `f495350e-b74b-40eb-96ba-72d3d4c38424` |

Both came through the pipeline, and I approved production in GitHub each time: [run for 1.0.0](https://github.com/YusraAnum/learn-mcp/actions/runs/52164751229), [run for 1.0.1](https://github.com/YusraAnum/learn-mcp/actions/runs/52180974472). Each environment has its own two test users: Alice (shared database) and Bob (enterprise database).

| Level | What ran | Result for 1.0.1 | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Typecheck, `scripts/check-architecture.sh` | pass, on my computer and in the pipeline | The run for 1.0.1. The rules are in `ARCHITECTURE.md` |
| 2. Automated tests | 588 tests, with the cross-tenant suite and the eval gate | 588 of 588 | The same run |
| 2. Cross-client test | 15 prompts that make all 31 tools run, in Claude and in ChatGPT, on production | 15 of 15 in both, two of them in ChatGPT at the second try. This ran on 1.0.0 | `TEST-PLAN.md` |
| 3. Browser, on staging | Playwright in Chrome: 9 oracle cases, the next page, the dark theme and the order form | 12 of 12, no console errors | `verification/browser/results.md` and its screenshots |
| 4. Domain, on staging | My 11 answers from Excel and the policy files, compared exactly | 11 of 11 | `verification/oracle.md`, `verification/comparison.md` |
| Companies kept apart, on staging | `npm run tenants` with both users | 6 of 6 | `scripts/tenant-check.ts` |

Release 1.0.0 passed the same checks on staging, and the oracle (11 of 11) and tenant check (6 of 6) on production too.

## What the release changed: speed

The databases are in Ohio. Before, the Worker ran near the user, and every trip to the database crossed the ocean. Now it runs in Chicago. These are the same checks from my computer on staging, before and after. The figures are the median time inside the tool, from the server's log.

| Tool | 1.0.0 | 1.0.1 | Calls |
| --- | --- | --- | --- |
| `get_sales_summary` | 1,476 ms | 99 ms | 11 and 11 |
| `list_orders` | 1,477 ms | 92 ms | 12 and 12 |
| `search_sales_policy` | 1,763 ms | 236 ms | 6 and 6 |

## Going back, practised on production

The approved run put 1.0.1 live for everybody. Then I practised going back and a gradual rollout, with both versions already uploaded (28 December, UTC 22:40 to 22:56 on the 27th):

| Step | What happened |
| --- | --- |
| Back to 1.0.0 | 4 seconds. The smoke check passed, and the answers came from the old version |
| 1.0.1 for 10% of the calls, for 15 minutes | 4 of 30 test calls went to it. 15 tool calls from Claude, over both versions, all worked |
| 1.0.1 for 100% | The live-version check and the smoke check passed, and 6 of 6 test calls ran in Chicago |

## What failed and what I changed

| Where | What failed | What changed |
| --- | --- | --- |
| Review of 1.0.0 | Staging and production had the same database owner password | Staging has its own now. All 13 findings are in `REVIEW.md` |
| Tenant check, 1.0.0 on production | The first run stopped with a network error | Nothing. The next run passed |
| Tenant check and oracle, 1.0.1 on staging | 4 of 6 and 2 of 11 failed: each user got the other company's rules | Not a leak. I had signed in as Bob on Alice's page, and the other way round. The company in each sign-in proved it. With the right names, all passed |
| ChatGPT, prompt 7 | I answered it after I had started prompt 8, so both orders were in one draft | Nothing. The question before saving showed it |
| ChatGPT, prompt 9 | It chose the step 17 connector | I refused the call and used only the production connector |

## What this does not prove

- **The full cross-client test on 1.0.1.** All 15 prompts ran on 1.0.0. Three ran again in the Claude Desktop app during the gradual rollout. The tools are the same in 1.0.1; only the place where the server runs is different.
- **A second review.** A second AI reviewed 1.0.0. The small change in 1.0.1 was not reviewed separately.
- **Real load.** Nobody has tried many users at once.
- **That the apps always choose the right tool.** Each prompt ran once or twice.
- **Every wrong figure.** Eleven cases are a sample, and both companies start with the same sample orders. The policies and the tenant check cover a leak between them.
- **The time a user waits.** The figures are the time inside the server. The app's own thinking comes on top.
