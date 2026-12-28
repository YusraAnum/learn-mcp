# Business oracle

Questions about the test data, with answers that I worked out myself, without the server's code. `npm run oracle` asks the live server the same questions and compares.

**Source:** `rows-alice.csv` and `rows-bob.csv`, the raw order lines of the two test companies, copied straight from the database with no totals; and the policy files in `policies/`. An amount is `quantity` times `unit_price`.

**Match rule (my choice, 27 December 2026):** exactly equal. Money to the cent, names and policy text letter for letter. A small difference in money can be a real mistake.

**Browser driver (my choice, 27 December 2026):** Playwright. It is a script that I can run again before each release in step 18, and it needs no sign-in to my own Claude account. It doesn't show that the widgets work inside claude.ai; my screenshots from the manual pass cover that.

| # | User | Question | Call | Look at | Oracle answer | How I got it |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Alice | Money total: revenue from 10 to 20 March 2026 | `get_sales_summary {"groupBy":"month","from":"2026-03-10","to":"2026-03-20"}` | `grandTotal.revenue` | 955.15 | Excel: order_date filter 10 to 20 March, 37 lines, sum of quantity x unit_price |
| 2 | Alice | Money total: revenue on 15 May 2026 | `get_sales_summary {"groupBy":"month","from":"2026-05-15","to":"2026-05-15"}` | `grandTotal.revenue` | 129.15 | Excel: order_date filter 15 May, 7 lines, sum of quantity x unit_price |
| 3 | Alice | Top product by revenue, 1 to 7 June 2026 | `get_sales_summary {"groupBy":"product","from":"2026-06-01","to":"2026-06-07"}` | `groups.0.label` | Espresso Blend 1kg | Excel: order_date filter 1 to 7 June, 20 lines. Claude grouped the amounts by product, and I added them: 32 + 96 + 32 = 160, the largest |
| 4 | Alice | Top customer by revenue, 1 to 7 June 2026 | `get_sales_summary {"groupBy":"customer","from":"2026-06-01","to":"2026-06-07"}` | `groups.0.label` | Al-Noor Bakery | The same 20 lines, grouped by customer: 96 + 32 + 12.6 + 13 + 13 = 166.6, the largest |
| 5 | Alice | Date edge: orders from 28 February to 1 March 2026, both days included | `list_orders {"from":"2026-02-28","to":"2026-03-01"}` | `totalMatching` | 1 | Excel: order_date filter 28 February to 1 March, 1 line, so 1 order |
| 6 | Alice | Date edge: orders on the last day of the year | `list_orders {"from":"2026-12-31","to":"2026-12-31"}` | `totalMatching` | 2 | Excel: order_date filter 31 December, 5 lines. Four have the same order number and one is different, so 2 orders |
| 7 | Alice | Empty result: orders in December 2025 | `list_orders {"from":"2025-12-01","to":"2025-12-31"}` | `totalMatching` | 0 | Excel: order_date filter 1 to 31 December 2025, 0 of 1130 lines found |
| 8 | Alice | Orders with Green Tea in April 2026 | `list_orders {"product":"Green Tea","from":"2026-04-01","to":"2026-04-30"}` | `totalMatching` | 2 | Excel: product filter Green Tea, then counted the lines dated in April. My first count was 3, because I had typed over a cell by mistake: the category and price of that line didn't fit |
| 9 | Bob | Units sold from 10 to 14 August 2026 | `get_sales_summary {"groupBy":"month","from":"2026-08-10","to":"2026-08-14"}` | `grandTotal.units` | 72 | Excel: order_date filter 10 to 14 August, 19 lines, sum of quantity. Done in Alice's sheet: the two files are identical, byte for byte |
| 10 | Bob | Cross-tenant: the rule on a new customer's first purchase. It must be Bob's, not Alice's | `search_sales_policy {"question":"What discount may a new customer get on a first purchase?"}` | `passages.0.content` | New customers may receive no more than 10% off their first purchase. | Read in policies/bob-enterprise/discounts.md, rule 1 |
| 11 | Alice | Cross-tenant: the same question. It must be Alice's rule | `search_sales_policy {"question":"What discount may a new customer get on a first purchase?"}` | `passages.0.content` | A first-time customer may get a discount of up to 15% on their first order. | Read in policies/alice-shared/discounts.md, rule 1 |

Both companies have the same sample orders, so a leak would not show in a sales figure. Their policies differ, so cases 10 and 11 would show it. The cross-tenant tests check the orders with different data.
