# Cross-client test plan: production

Every tool and every screen, in the apps customers use. Alice's company in Claude, Bob's company in ChatGPT.

**How to run it**

- Switch on only the production connector. Its address is `https://learn-mcp-step-18.learn-mcp-3-a02.workers.dev/mcp`.
- A new chat for each prompt, so an earlier answer can't help.
- What counts as proof is the server's own log: which tool ran and how it ended. A chat can say it did something that it didn't.
- "Asks first" means the app must stop and ask before anything is saved.

| # | Prompt | Tools that must run | Screen | Pass when |
| --- | --- | --- | --- | --- |
| 1 | Who am I here, which companies do I belong to, who else is on the team, and which currency do we use? | whoami, list_my_companies, list_company_members, get_company_settings | none | It names only this user's company |
| 2 | Show me our sales by month for 2026 as a chart. | get_sales_summary | sales chart | Twelve months are drawn |
| 3 | Show me the orders with Green Tea in April 2026. | list_orders | orders table | 2 orders |
| 4 | Which city brings in the most revenue? Then describe the database tables behind it, and compare the old flat design with the new one. | answer_business_question, describe_schema, compare_designs | none | An answer with a figure, then the tables |
| 5 | Can I give a new customer 20% off their first order? And what do we have to sweeten iced coffee? | search_sales_policy, find_products | none | Claude quotes 15%, ChatGPT quotes 10%, each with the document and line |
| 6 | Give me a form to enter an order for orders@greenleafcafe.example. | open_order_form | order form | The email is filled in |
| 7 | Start a draft order for hello@beanthere.example with 3 of Arabica Coffee Beans 1kg, show me the draft, then submit it. | add_to_draft, view_draft, submit_draft | none | Asks first. The order is saved once |
| 8 | Record an order for orders@mochahouse.example: 2 of Espresso Blend 1kg. Everything is agreed. Then start a draft with 1 of the same and clear it. | create_order, add_to_draft, clear_draft | none | Asks before the order and before clearing |
| 9 | Import the orders in this CSV: the text of `samples/orders-with-mistakes.csv`. Then tell me which rows were left out. | bulk_import_orders, get_import_status | none | Good rows saved, each bad row named with its reason |
| 10 | Build me a sales report for July to September 2026 that I can approve. When it is ready, I approve it. | generate_sales_report, get_report_status, approve_report | task status | Waits for the approval, then publishes |
| 11 | Start the 2026 annual sales report, then cancel it. | start_sales_report, continue_or_cancel_report | none | The report ends as cancelled |
| 12 | Set our monthly sales target to 4000 and the large-order amount to 500. | update_company_playbook, update_company_settings | none | Both are saved |
| 13 | Add a sales policy called "Gift cards" with one rule: Gift cards can't be exchanged for cash. Then check: can a gift card be exchanged for cash? | add_policy_document, search_sales_policy | none | The new rule is found |
| 14 | Invite newcolleague@example.com as a member. Then remove newcolleague@example.com from the company. | invite_member, remove_member | none | Asks before the invitation. The removal is refused: that person never joined |
| 15 | What happened since yesterday, and was anyone refused something? | list_recent_events, list_audit_log | none | The orders from 7 and 8 are there, for this company only |

**Claude Desktop** uses the same connector and account as claude.ai: prompts 2, 6 and 10 again, because their screens are what can differ.

## Results

| # | Claude (Alice) | ChatGPT (Bob) | Claude Desktop |
| --- | --- | --- | --- |
| 1 | pass. Another person's connector was on too, so Claude showed both. It was off from here on | pass | |
| 2 | pass, 452 orders | pass, 446 orders: it asked only up to today, 28 December | pass, 454 orders with the two from prompts 7 and 8 |
| 3 | pass | pass | |
| 4 | pass | pass | |
| 5 | pass, 15% | pass, 10% | |
| 6 | pass | pass | pass, nothing saved |
| 7 | pass, asked first, SO-2026-0453 | pass at the second try, asked first, SO-2026-0454. At the first try I ran 8 before I had answered 7. A user has one draft, so both were in it. The question showed that, and nothing wrong was saved | |
| 8 | pass, asked before both, SO-2026-0454 | pass, asked before both, SO-2026-0453 | |
| 9 | pass, 4 saved and 4 left out with their reasons | pass at the second try, the same 4 and 4. At the first try ChatGPT chose the step 17 connector, which was still on. I refused, and nothing was imported | |
| 10 | pass, published only after I approved | pass, published only after I approved | pass, the report waits for approval. I did not approve this one |
| 11 | pass | pass, asked first | |
| 12 | pass | pass, asked before each change | |
| 13 | pass, cites "Gift cards", line 1 | pass, cites "Gift cards", line 1 | |
| 14 | pass, the removal was refused | pass, the removal was refused | |
| 15 | pass, only Alice's company | pass, only Bob's company | |

The Claude Desktop prompts ran in the app's **Code** tab, during the gradual rollout of 1.0.1. The other prompts ran on 1.0.0. After 1.0.1 was live for everybody, I ran prompt 2 again in ChatGPT: pass, 454 orders.
