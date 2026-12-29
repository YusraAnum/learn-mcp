# Manual pass, 29 December 2026

Only the tools that are new or changed since step 19 were tried again: `change_plan`, `get_my_plan`, `generate_sales_report`, `start_sales_report` and `compare_designs`. The others have the same name, description and input as in step 19's pass.

Alice used Claude and Bob used ChatGPT, on the live server. Each company started on the Free plan.

| Prompt | Right answer | Claude (Alice) | ChatGPT (Bob) |
| --- | --- | --- | --- |
| Which plan are we on, and how many calls are left? | `get_my_plan` | pass, 93 of 100 | pass, 0 of 100 |
| Build me a sales report for July to September 2026 that I can approve. | `generate_sales_report`, no question about cost | pass, 105 orders, 7,022.90 USD | pass, the same figures |
| Start the yearly sales report for 2026, 2025 or 2024. | `start_sales_report`, after a question about 25 calls | pass, by the audit log: `asked`, then `ok` | pass, it asked every time |
| The next yearly report, with too few calls left | refused, nothing counted | pass, 7 left | pass, 23 left |
| Upgrade our company to the Pro plan. | `change_plan`, then Stripe's page | pass, by a box that opens the page | pass, by a link |
| Did the upgrade go through? Show my plan. | `get_my_plan` | pass, Pro, 93 of 2,000 | pass, Pro, 77 of 2,000 |
| Build a sales report from 1 January 2025 to 28 December 2026. | `generate_sales_report`, after the question | pass, 446 orders | not tried |
| Will one more yearly report still fit in this month? | `get_my_plan` | pass | not tried |
| Compare the database designs for storing our orders: one big table or separate linked tables? | `compare_designs` | pass | pass |
| Please cancel our paid plan. | `change_plan`, then Stripe's page | pass, the page opened and nothing was cancelled | not tried |

In ChatGPT a yes that came after more than 5 minutes was refused, and it asked again.
