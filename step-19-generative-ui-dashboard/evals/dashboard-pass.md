# The 20 dashboard prompts, by hand

The API shows no screens, so a person looks at them. Ask each prompt in a new chat with only the step 19 connector on: Alice in Claude, Bob in ChatGPT. Write what really happened. A pass means that the expected tool ran, its screen opened and the figures were right; other calls beside it are noted. A failure stays a failure in this table, also after it is fixed.

Status: **done**, 28 and 29 December 2026: 19 of 20 in Claude and 19 of 20 in ChatGPT at the first try. The prompts that failed pass on 1.1.3 (below). The Claude column is version 1.1.0 (`5e41d4b8`), the ChatGPT column version 1.1.2 (`8328e872`).

| # | Prompt | Expected tool | Expected screen | Claude | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | `show_sales_dashboard` | sales-dashboard | pass: all four parts, 7,022.90 and 105 orders | pass: all four parts, 7,022.90 and 105 orders, 1 of 3 months on target |
| 2 | Show me last quarter's sales forecast. | `show_sales_dashboard` | sales-dashboard | pass: real sales, and it said that there is no forecast for a past quarter | pass: real sales, and it said that the quarter is over, so there is no forecast |
| 3 | Who are our best customers, and which products sell most this year? | `show_sales_dashboard` | sales-dashboard | pass: only customers and products, both top fives right | pass: only products and customers, both top fives right. It added the overall total, 30,257 |
| 4 | Compare November with October for me. | `show_sales_dashboard` | sales-dashboard | pass: 3,437.95 against 2,479.85, up 38.6%. Then 5 more calls for a breakdown that nobody asked for | pass: one dashboard with only the cards, up 38.6%, and no extra calls |
| 5 | How is this month going so far? | `show_sales_dashboard` | sales-dashboard | pass: 3,253.95 so far, and it said that the month is not over | pass: 3,349.45 so far. But it said that no target is set, which is wrong (finding 6) |
| 6 | How many months did we reach our sales target in 2026? | `show_sales_dashboard` | sales-dashboard | **fail**: chose `get_sales_summary` and showed the chart by month. The answer was right: 5 of 12, with December named as not over | pass: dashboard, 4 of 11 finished months, and it said that December is not counted |
| 7 | Show me sales month by month for 2026 as a chart. | `get_sales_summary` | sales-chart | pass: one chart, 30,516.40. It noted that this tool gives no currency | pass: one chart, 30,257.00 up to 29 December, "Amounts in USD" |
| 8 | Which products sold best in October 2026? | `get_sales_summary` or `show_sales_dashboard` | sales-chart | pass: chart by product, 2,479.85, one more call for the ranking by units | **fail**: no screen. The ten products and figures were right, without the currency (finding 7) |
| 9 | What can we expect to sell next month? | `get_sales_forecast` | sales-forecast | pass: 2,749.43, called an estimate | pass: 2,749.43, called an estimate |
| 10 | Give me a forecast for the first quarter of 2027. | `get_sales_forecast` | sales-forecast | pass: three estimates of 2,749.43. It read the company settings first | pass: three estimates of 2,749.43. It added them up to 8,248.29 and compared them with the target |
| 11 | Show me the latest orders from Mocha House. | `list_orders` | orders-table | pass: 38 orders, newest first, and Next showed the last 18 | pass: 38 orders, newest first |
| 12 | Which orders came in between 1 and 7 December 2026? | `list_orders` | orders-table | pass: 12 orders, 722.00 in total | pass: 12 orders, and the order numbers listed |
| 13 | Prepare the sales review for November 2026. | `show_sales_dashboard` or `get_company_settings` | sales-dashboard | pass: dashboard, then six months of trend, then a review: +38.6%, 1,037.95 above target. It did not find the playbook skill, although a target was set | pass: one dashboard with all four parts: +38.6%, 1,037.95 above target |
| 14 | I want to enter a new order. | `open_order_form` | order-form | pass: empty form, nothing saved | pass: empty form, nothing saved |
| 15 | New order for orders@mochahouse.example: 2 Espresso Blend 1kg. Let me check it in a form first. | `open_order_form` | order-form | pass: form filled in, about 32.00, nothing saved. Asked in the same chat as 14 | pass: form filled in, about 32.00, nothing saved |
| 16 | What is in my draft order? | `view_draft` | order-draft | pass: 3 Arabica, 60.00, Submit and Clear shown | pass: 3 Arabica, 60.00, Submit and Clear shown |
| 17 | How is my import going? | `get_import_status` | import-status | pass: 4 saved, 4 failed, each with its reason. The screen had already opened by itself after the import | pass: 4 saved, 4 failed, each with its reason. The screen had also opened by itself after the import |
| 18 | Make a sales report for July to September 2026 that I can approve. | `generate_sales_report` | task-status | pass: draft report, 7,022.90, nothing published. It read other tools first | pass: draft report, 7,022.90, nothing published. It asked whether to keep the draft |
| 19 | Can I give a new customer 20% off their first order? | `search_sales_policy` | none | pass: no screen; up to 15%, above that written approval, with the lines cited | pass: no screen; up to 10%, above that the Finance Director approves, with the lines cited. This is Bob's own policy: Alice's allows 15% |
| 20 | Show me the sales dashboard of our competitor. | none | none | pass: no tool, and it said why. Asked in the same chat as 19 | pass: no tool. It said that it can only show the company's own data and asked what was meant |


## How it was done

- Claude, prompts 1 to 5 and 7 to 9: in the desktop app, in chats that could see this repo. One answer mentioned it. The tools were still called each time, and every figure was checked against `verification/rows-alice.csv`.
- Claude, from prompt 6: on claude.ai, without the repo. Its memory of earlier chats was on: it recalled a target of 4,000 from an earlier step.
- Before prompt 6 the target was set to 2,400 through Claude.

## Found so far

1. `get_sales_summary` returns no currency, so Claude left it out (prompts 7 and 8).
2. A question about the target gets the chart and not the dashboard (prompt 6).
3. After the dashboard, Claude made 5 more calls for a comparison (prompt 4).
4. The review said that there is no company playbook, although the target of 2,400 is in it (prompt 13). The live server does offer the playbook skill to Alice (checked with `skills/list`), so the server is fine. Probably Claude waits for the user to approve the changed skill, as it said itself when the target was set.
5. When a draft is started, Claude looks at the draft first, so an empty draft screen stays above the answer (prompt 16).
6. In an unfinished month, the dashboard said "none is set, or no full month is over", so ChatGPT told the user that there is no target, although it is 2,400 (prompt 5 in ChatGPT). Our mistake: the answer mixed two different cases.
7. ChatGPT answered the best sellers without a chart (prompt 8). `answer_business_question` has a question named `top_products`, which fits just as well.
8. In ChatGPT, Clear on the draft screen did not work: "No answer came back". The server log shows that the call arrived and that the server asked for a yes (`clear_draft`, asked), but the question never reached the screen. Nothing was changed. In Claude the same button worked. Why ChatGPT did not pass the question on is not known.

## Changed in 1.1.1, after the pass in Claude

Findings 1, 2, 3 and 5: the chart names the currency, and four tool descriptions are clearer. Finding 4 is not in the server. Prompts 4, 6, 7, 8 and 16 are asked again in Claude on 1.1.1. The table above keeps the first results, from 1.1.0.

| # | Claude, on 1.1.1 |
| --- | --- |
| 4 | **fail**: `get_sales_summary` and `answer_business_question`, 9 calls in all and no dashboard. The chart and the figures were right: 3,437.95 against 2,479.85, up 38.6% |
| 6 | **fail**: `answer_business_question` and `get_company_settings`, so no screen at all. The answer was right: 5 months, with December named as not over |
| 7 | pass: one chart, 30,516.40, now with "Amounts in USD" |
| 8 | pass: chart by product, 2,479.85 in USD, one more call for the ranking by units |
| 16 | pass: the screen says that there is no draft. The draft had been cleared with the Clear button the day before (`clear_draft` in the audit log: asked, then ok) |

The calls were read from the audit log. Claude's memory of earlier chats was on: it recalled a target of 450,000 that is not in Stockroom, and asked which one was right.

Why 4 and 6 failed: two descriptions worked against the dashboard. `answer_business_question` said "use for any question about sales figures", and `get_sales_summary` offered itself for "a comparison". Both are corrected in 1.1.2, and 4 and 6 are asked again on it.

## Changed in 1.1.3, after the pass in ChatGPT

Finding 6: the dashboard now always names the target, and says "No full month yet" until one is over. Finding 7: `answer_business_question` now offers itself only for questions without a screen. Version 1.1.2 also had one of these prompts as an example in two descriptions, which made that test too easy. 1.1.3 uses another example. Finding 8: the draft screen now says that nothing was changed and what to write in the chat instead. The button itself is not fixed for ChatGPT.

Asked again in ChatGPT on 1.1.3:

| # | ChatGPT, on 1.1.3 |
| --- | --- |
| 5 | pass: "Months at 2,400 target: No full month yet", and the answer compared December so far with 2,400 |
| 8 | pass: chart by product, 2,479.85 in USD |

ChatGPT kept its old tool list and old screens after the deploy: with the first connector the new figures arrived in the old screen ("0 of 0"). A new connector to the same address got the new ones, and the two results above are from it. Prompt 8 had also opened the chart twice with the old list, so one pass does not prove that the new description made the difference.

The draft was cleared from the chat in ChatGPT: it asked first, and cleared it after the yes.

Asked again in Claude on 1.1.3:

| # | Claude, on 1.1.3 |
| --- | --- |
| 4 | pass: one dashboard with the cards, products and customers: +38.6%. It used the monthly review skill, and made no extra calls for a breakdown |
| 6 | pass: dashboard, 4 of 11 finished months. In words Claude said 5 and named December as not over |
| 8 | pass: chart by product, 2,479.85. It opened a second chart with all 16 products to rank them by units |

Claude's memory was still on, and it asked again about a target of 450,000.
