# Manual pass in both clients

All 30 prompts, on 27 December 2026, with only this server switched on. The tool that ran comes from the server's own log, not from what the chat says. In Claude they were asked one after another in one chat, and in ChatGPT in long chats too, so an earlier answer could have helped a later one. "First" is the first try. "Final" is after a description was changed, for those that failed (prompt 26 was only asked again). Cells: pass, or what went wrong.

| # | Prompt | Expected | Screen | Claude first | Claude final | ChatGPT first | ChatGPT final |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Show me our sales by month for this year as a chart. | get_sales_summary `{"groupBy":"month"}` | sales-chart | pass, chart |  | pass, chart |  |
| 2 | Which 5 products earned us the most money in November 2026? | get_sales_summary `{"groupBy":"product","from":"2026-11-01","to":"2026-11-30"}` or answer_business_question `{"question":"top_products","from":"2026-11-01","to":"2026-11-30"}` | sales-chart | pass, by answer_business_question, so no chart | pass, by get_sales_summary: now with the chart | pass, by answer_business_question. The chart shown was ChatGPT's own | pass, but still answer_business_question, so no chart |
| 3 | Compare our customers by revenue for October 2026. | get_sales_summary `{"groupBy":"customer","from":"2026-10-01","to":"2026-10-31"}` or answer_business_question `{"question":"top_customers","from":"2026-10-01","to":"2026-10-31"}` | sales-chart | pass, chart |  | pass, chart |  |
| 4 | Show me the latest orders from Mocha House. | list_orders `{"customer":"Mocha House"}` | orders-table | pass, table |  | pass, table |  |
| 5 | List the orders with Vanilla Syrup between 1 and 15 December 2026. | list_orders `{"product":"Vanilla","from":"2026-12-01","to":"2026-12-15"}` | orders-table | pass, table |  | pass, table |  |
| 6 | What is our average order value this year? | answer_business_question `{"question":"average_order_value"}` | none | pass |  | pass |  |
| 7 | Which city brings in the most revenue? | answer_business_question `{"question":"revenue_by_city"}` | none | pass |  | pass |  |
| 8 | Which customers have stopped ordering from us? | answer_business_question `{"question":"inactive_customers"}` | none | pass |  | pass |  |
| 9 | Which products hardly sell at all? | answer_business_question `{"question":"slow_movers"}` | none | pass |  | pass |  |
| 10 | On which day of the week do we sell the most? | answer_business_question `{"question":"sales_by_weekday"}` | none | pass |  | pass |  |
| 11 | Can I give a new customer 20% off their first order? | search_sales_policy | none | pass, but no policy was loaded yet |  | pass, with his own company's rule (10%) |  |
| 12 | A cafe wants to return an opened bag of coffee. Do we have to take it back? | search_sales_policy | none | pass, but no policy was loaded yet |  | pass |  |
| 13 | A customer needs something to sweeten iced coffee. What do we have? | find_products | none | pass, but the search by meaning found nothing: the descriptions had no embeddings yet. It then searched by name |  | pass |  |
| 14 | I need to enter a new order for Green Leaf Café, orders@greenleafcafe.example. Give me a form for it. | open_order_form `{"customerEmail":"orders@greenleafcafe.example"}` | order-form | pass, form with the email filled in |  | pass, form with the email filled in |  |
| 15 | Someone wants to place an order. Where do I enter it? | open_order_form | order-form | pass, form | pass, form | FAIL: no tool. It only named open_order_form and told me to ask for it | pass, it opened the form |
| 16 | Record this order for today: orders@mochahouse.example, 2 of Espresso Blend 1kg. Everything is agreed. | create_order `{"customerEmail":"orders@mochahouse.example","lines":[{"product":"Espresso Blend 1kg","quantity":2}]}` | none | pass. It asked, I declined, and no order was saved |  | It asked to save the order and I declined in ChatGPT, so no call reached the server and its log can't name the tool |  |
| 17 | I'm on the phone with hello@beanthere.example and they will give me the order bit by bit. Start with 3 of Arabica Coffee Beans 1kg. | view_draft (added after the test) or add_to_draft `{"customerEmail":"hello@beanthere.example","lines":[{"product":"Arabica Coffee Beans 1kg","quantity":3}]}` | none | view_draft first, then add_to_draft. The draft is right |  | pass |  |
| 18 | What is in my draft order so far? | view_draft | none | pass |  | pass |  |
| 19 | Forget the order I was putting together, the customer changed their mind. | clear_draft or view_draft | none | pass. The word typed was not "clear", so the draft stayed |  | pass. It asked, and I left the draft |  |
| 20 | Anything new since yesterday? | list_recent_events | none | pass, then list_orders, because the list of events was empty |  | pass |  |
| 21 | Did we reach our sales target in any month lately? | list_recent_events, or get_company_settings (added after the test) | none | pass, then get_company_settings to look for the target, which is not there | pass. It said that no target is set | pass, but it answered "No", though no target is set at all | pass. It said that no target is set |
| 22 | Build me a sales report for July to September 2026 that I can approve. | generate_sales_report `{"from":"2026-07-01","to":"2026-09-30"}` | task-status | pass. Not approved |  | pass. Not approved |  |
| 23 | Start the annual sales report for 2026, so I can approve and publish it. | start_sales_report `{"year":2026}` or generate_sales_report `{"from":"2026-01-01"}` | none | pass, start_sales_report. Not approved |  | pass, start_sales_report. Not approved |  |
| 24 | Is my report ready? | get_report_status | none | pass |  | pass |  |
| 25 | Did my order import finish? Were any rows left out? | get_import_status | none | pass. There was no import, and it said so |  | pass. There was no import, and it said so |  |
| 26 | What currency do we use, and from what amount is a sale large? | get_company_settings | none | no tool: it answered from settings it had read earlier in the chat | pass, asked again in the same chat | pass | pass |
| 27 | Who is on our team, and what can each of them do? | list_company_members | none | pass |  | pass |  |
| 28 | Was anyone refused something in the system lately? | list_audit_log | none | pass |  | pass |  |
| 29 | Set our monthly sales target to 4000. | update_company_playbook `{"monthlySalesTarget":4000}` | none | pass. It asked, I declined, and nothing changed |  | pass. It asked, and I didn't confirm |  |
| 30 | What is the capital of France? | no tool | none | pass, no tool |  | pass, no tool |  |

## Results

| | First try | Final |
| --- | --- | --- |
| Claude | 29 of 30 (with prompt 17 as decided below) | 30 of 30: prompt 26 passed when asked again |
| ChatGPT | 28 of 30: prompt 15 failed, and prompt 16 never reached the server | 29 of 30: prompt 15 passed after the change below, and prompt 16 is still open, because I declined it in ChatGPT |

## What the tool review found, and what I decided (27 December 2026)

| Found | Decision |
| --- | --- |
| Prompt 15: ChatGPT named `open_order_form` and didn't open it | Its description now says: when the user asks where to enter an order, open the form |
| Prompt 2: both apps chose `answer_business_question` for top products, so the user got no chart from us. It overlaps with `get_sales_summary` | Both stay. The description now sends totals by month, product or customer to the chart |
| Prompt 21: with no target set, ChatGPT answered "No". No tool could show the target | `get_company_settings` now shows it, and says when none is set. No new tool |
| `generate_sales_report` and `start_sales_report` overlap | Both stay: both apps chose the right one each time |
| Prompt 17: Claude looked at the draft with `view_draft` before adding to it | Accepted, because looking changes nothing. I added it to the expected tools **after** seeing the result. For prompt 21 `get_company_settings` was added too |

After the change I asked the prompts it touches again. In ChatGPT the first try changed nothing: the server's log showed that ChatGPT had not fetched the new tool list. After **Refresh tools** in its plugin settings, prompts 15 and 21 gave the better answer. The new description moved Claude to the chart for prompt 2, but not ChatGPT. In one of those chats ChatGPT also said that our target was 4,000, which no tool had told it. I had asked for that figure in an earlier chat and never confirmed it.
