# Step 19 plan: an intent-driven sales dashboard

Status: approved by me on 28 December 2026.

## The idea

There is no dashboard page and no menu. The user asks in plain language, and the model chooses which approved screen to show and which parts go on it. The server fills those parts with live Neon data for the signed-in user's company. The model never writes HTML and never passes figures to a screen: it only chooses parts and dates.

This is the "approved parts" choice from book lesson 20.10, between a fixed screen and an open one.

## The widget library

Five parts in `widgets/library/`, all with the same basic props (`title`, `note`, `currency`, and the part's own data) and one set of theme colours that follow the chat's light or dark mode.

| Part | Good for | Not for |
| --- | --- | --- |
| KPI card | One headline number, with its change from the period before | Comparing many items |
| Chart | A trend over months, or a ranking of products or customers | Exact single records |
| Table | Individual records to read or page through | A trend |
| Form | Something that the user must fill in or check before it is saved | Showing data only |
| Report | A job with steps, its progress, then its result | A quick question |

A screen is a small file that puts these parts together. A tool names its screen, as in step 9.

## Two new tools

- **`show_sales_dashboard`** (read only). Input: `from`, `to`, and `sections`, a list of one to four of `kpis`, `trend`, `products`, `customers`. The model picks the sections that fit the question, and they arrive on one screen in one call. `kpis` holds revenue, orders, units and average order, each compared with the period of the same length before it, and the number of months that reached the company's target, if it has one.
- **`get_sales_forecast`** (read only). An estimate for the next one to three months: the average of the last three complete months. The screen always calls it an estimate and says how it was worked out. With fewer than three complete months it gives no number and says why.

## Ten intents

| # | The user asks | Tool | Skill | Screen and parts |
| --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | `show_sales_dashboard` (kpis, trend) | none | Dashboard: KPI cards, chart |
| 2 | Who are our best customers, and what sells most this year? | `show_sales_dashboard` (products, customers) | none | Dashboard: two charts |
| 3 | Show me sales by month for 2026 | `get_sales_summary` (month) | none | Sales chart: chart |
| 4 | What can we expect to sell next month? | `get_sales_forecast` | none | Forecast: KPI card, chart |
| 5 | Show me the latest orders from Mocha House | `list_orders` | none | Orders: table |
| 6 | Prepare November's sales review | `show_sales_dashboard` (kpis, products, customers), `get_sales_summary` (month), playbook, policy search | `monthly-sales-review` | Dashboard and one chart, then a short written review |
| 7 | I want to enter a new order | `open_order_form` | none | Order form: form |
| 8 | What is in my draft order? | `view_draft` | none | Draft: table, missing items, Submit and Clear buttons |
| 9 | How is my import going? | `get_import_status` | none | Import: KPI cards, progress, table of failed rows |
| 10 | Make the full 2026 sales report | `generate_sales_report` | none | Report: steps, then KPI cards and tables |

Between them these use every source the server has: Neon (1 to 6), the user's Durable Object (8), the import queue (9) and the Workflow (10).

## How the model picks the right one

- One question with one breakdown: `get_sales_summary`. An open question ("how did we do"), or two or more views: `show_sales_dashboard`. A saved report that somebody approves: `generate_sales_report`. Each description says this, and names the other tool.
- The `monthly-sales-review` skill changes from three separate chart calls to one dashboard and one chart. (I planned one screen. But a dashboard has one period, and the review needs one month for its figures and six for its trend.)

## What keeps it safe

- The company comes only from the token. No new tool takes a company or user ID. Both new tools read through `forTenant()`, so row-level security applies.
- A button on a screen calls a tool with the user's own sign-in, and the server checks everything again. Submit and Clear on the draft ask for a yes first, as in the chat.
- Names from the data are shown as text and never as HTML. A screen loads nothing from outside.
- Every tool still answers in text, for a client that shows no screens.

## Tests

- The new figures against the oracle's hand-worked numbers, months with no orders, and an empty company.
- Both new tools, and every screen, in the cross-tenant suite.
- 20 prompts with the expected tool and screen, run in Claude (Alice) and in ChatGPT (Bob).

## Left out on purpose

- Screens designed freely by the model (open screens): harder to keep safe and to test.
- A date picker or menus on the dashboard: the user asks again in the chat.
- A smarter forecast: there is too little data for one to be honest.
