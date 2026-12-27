# Verification: Stockroom sales server, step 17, 27 December 2026

For the commit tagged `step-17-done`. The code is that of commit `3536054`; after it came only this link and the screenshots. Deployed version: `0548df0a-1a96-46ef-b90c-21d417a7d0ae` at https://learn-mcp-step-17.learn-mcp-3-a02.workers.dev/mcp. The two test users are Alice (shared database) and Bob (enterprise database), in two test companies.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck`, `scripts/check-architecture.sh` | pass, on my computer and in CI | [CI run on commit `3536054`](https://github.com/YusraAnum/learn-mcp/actions/runs/52142375447). The rules are in `ARCHITECTURE.md` |
| 2. Automated tests | 587 tests, with the cross-tenant suite, and 30 eval prompts by hand in each app | 587 of 587. Claude 29 of 30 at first, then 30. ChatGPT 28 of 30 at first, then 29 | The same CI run for the tests, `evals/manual-pass.md` for the prompts |
| 3. Browser | Playwright in Chrome: 9 oracle cases, the next page, the dark theme and the order form, with the live server's own widgets and data | 12 of 12, no console errors, after two fixes to the check itself | `verification/browser/results.md` and its screenshots |
| 4. Domain | 11 questions that I answered in Excel or from the policy files, compared exactly | 11 of 11 | `verification/oracle.md`, `verification/comparison.md` |

**Why Playwright:** I can run the same script again before each release in step 18.

**Can the comparison fail?** Everything matched the first time, so I added a case that is wrong on purpose: my own first count for case 8. It was caught: oracle 3, server 2 (`verification/wrong-on-purpose-result.md`).

## What failed and what I changed

| Level | What failed | What changed |
| --- | --- | --- |
| 2 | ChatGPT described the order form and didn't open it (prompt 15) | The tool's description. It passed after a deploy and **Refresh tools** |
| 2 | ChatGPT said "No" about a sales target that was never set (prompt 21) | `get_company_settings` now shows the target, or that none is set |
| 2 | Top products came without a chart (prompt 2) | The description. Claude now shows the chart, ChatGPT still doesn't |
| 2 | One test of the request limit could fail when a minute ended during it | The test |
| 2 | In one repeat on my computer, 1 of 587 tests failed: the test database didn't answer within its time limit while other checks ran beside it | Nothing. That half passed again when it ran alone, and all tests pass in CI |
| 3 | First run, 0 of 12: the script left out a header that the server requires. The server was right to refuse | The script |
| 3 | Second run, 11 of 12: the preview page had no icon, so Chrome logged a 404 | The preview page |
| 4 | My first answer to case 8 was 3. I had typed over a cell | I corrected the cell and counted again before the comparison |

## What this does not prove

- **The widgets inside the apps.** Level 3 uses my own preview page. For Claude and ChatGPT there are only the screenshots of the manual pass.
- **Prompt 16 in ChatGPT.** I declined the call there, so it never reached the server.
- **That the apps always choose the right tool.** Each prompt ran once, or twice after a change. An app can choose differently next time.
- **Every wrong figure.** Eleven cases are a sample. Both companies have the same sample orders, so a leak of orders would not show in a figure. The policies (cases 10 and 11) and the cross-tenant tests cover that.
- **Cases 10 and 11 on a screen.** That tool has no widget, so they were compared at the tool only.
- **Writing through the order form.** The check opens the form and saves nothing.
- **Real load.** Nobody has tried many users at once, or a company with far more orders.
- **My answers to cases 3 and 4 are less independent.** Claude grouped the 20 lines by product and by customer, and I added them up.
