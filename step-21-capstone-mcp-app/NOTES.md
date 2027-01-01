# Step 21: moiz-stockroom-inventory

The app's name is `moiz-stockroom-inventory`. Its Worker is `learn-mcp-step-21`, as the bootcamp asks.

Live `/mcp` URL: not deployed yet

**Who did what.** The client interview, its questions, the product choice and the design decisions are Yusra's, who designed and directed this app and reviews every change. The code is written with Claude, as the bootcamp asks.

## Where it stands

- **1 January 2027, a clean base (prompt 3).** The sales code of step 20 is gone: orders, charts, search, skills, imports, reports, tasks, events and billing. What stayed: sign-in, companies and roles, confirmations, the audit log, rate limits, the widget parts and the test setup. Six tools are left: `whoami`, `list_my_companies`, `list_company_members`, `invite_member`, `remove_member`, `list_audit_log`.
- **Roles:** the shop's manager is `admin` and staff are `member`, the two roles the sign-in database already has.
- **Events and the Workflow come back with the two extras (prompt 6),** taken from step 20 and adapted to stock, so no unused code waits here until then.
- **Resources:** a new D1 database, `learn-mcp-step-21-auth`, for sign-in. A new Neon project, `moiz-stockroom-inventory` (Ohio, Postgres 18), for the shop's data, with the three migrations applied and no problem found by the role check. The Worker reaches it through its own Hyperdrive config, `learn-mcp-step-21`, with query caching off. Not deployed yet. Nothing is shared with step 20, which stays as it was.
- **Checks:** 184 tests pass, and the typecheck, build and architecture check pass.

## Design decisions

The decisions are Yusra's, made from the client interview in `CLIENT.md`. Claude translated them into English.

1. **Stock is a history, not a number.** Every change is a new dated entry, and old entries are never changed or deleted. The current stock is the total of the entries. After a count, a new entry records the difference (Q4, Q14).
2. **Six kinds of entry:** received, sold, damaged or expired, returned by a customer, returned to the supplier, count difference. Each has a date, a quantity, a reason and the person who made it (Q15, Q16).
3. **Sales are told once a day, by voice.** The shop is too busy for an entry after every customer. Important products can be updated straight away when needed. The app repeats the quantities and asks for a confirmation (Q17, Q18). The voice input is the AI app's own, so we don't build one. Still to test: Urdu in a noisy shop, and whether tools work in voice mode.
4. **Each product has a reorder level:** (daily sales × delivery days) + safety stock. For sugar, with example numbers: (15 × 2) + 15 = 45 packets. The safety stock covers a supplier who is one day late. The app only hears the sales at night, so it has to warn well before zero (Q3, Q18). The real numbers still have to come from Moiz.
5. **The server decides who made an entry.** `entered_by` comes from the signed-in user's verified token, as in `whoami`, and no tool has an input for a name. If a tool took a name, anyone could write "Moiz" and the record would be false. So every employee needs their own login (Q16).
6. **The same sale told twice is a question, not a guess.** Two layers: an idempotency key stops a repeated request from being counted twice, and when a product already has sales for that day, the server saves nothing yet and asks: "15 packets of sugar are already recorded for today. Is this the same entry again, or 15 more?" The key alone isn't enough, because a person who says it again makes a new call with a new key.
7. **Two roles, with least privilege.** The server checks the role on every call.

   | Action | Staff (helper) | Manager (Moiz) |
   | --- | --- | --- |
   | See stock | Yes | Yes |
   | Record received goods | Yes | Yes |
   | Record the day's sales | Yes | Yes |
   | Record damaged or expired goods | Sends a request | Approves or rejects |
   | Record a count difference | Sends a request | Confirms |
   | Change a reorder level | No | Yes |
   | Approve a supplier order | No | Yes |

   A request doesn't change the stock until the manager approves it, so nobody can hide missing goods as "damaged". Known limit: staff can still record a wrong sale or a wrong delivery. The name on each entry and regular counts are how the manager finds that.
8. **Every business table has the company's ID,** called `org_id` as in the earlier steps. The company comes from the verified token, and Postgres row-level security stops one shop from seeing or changing another shop's rows. Without it, two shops that both sell sugar could see each other's stock, or an entry could land in the wrong shop.
9. **A request waits in its own table, `stock_requests`.** Entries in `stock_movements` never change, so a line there can't go from pending to approved. When the manager approves, a new movement is created. A rejected request stays, with its status, as a record. While one is pending, the app shows it beside the stock (for example "20 ghee, 5 reported damaged").
10. **A sentence for one fact, a screen for comparing or for details.** "How much sugar is left?" gets one sentence. "What is about to run out?" opens the stock table, with the product, the quantity and the reorder level, and the low ones easy to see.

## Tables (draft)

Every table below also has `org_id`, and it is part of every key.

- `products`: name, unit, reorder level. No stock number: that is the total of `stock_movements`.
- `stock_movements`: the dated entries from decisions 1, 2 and 5.
- `suppliers`: name, phone number.
- `purchase_orders`: one line per order, with the supplier, the date and the approval status.
- `purchase_order_items`: one line per product in an order, with the quantity. One order has many items (one-to-many), so they can't share one row.
- `stock_requests`: a damaged, expired or count-difference report from staff, with its status, and who decided it and when.

For now a product has one usual supplier, kept in `products`, which fits Q6. If Moiz says that one product can come from several suppliers, this becomes a table of its own.

## Tools (draft)

| What the user says | Tool | Changes data? | `readOnlyHint` |
| --- | --- | --- | --- |
| "Today 15 sugar and 10 oil were sold" | `record_daily_sales` | Yes | false |
| "How much sugar is left?" | `get_stock_level` | No | true |
| "What is about to run out?" | `get_low_stock_products` | No | true |
| "5 packets of ghee broke" (staff) | `request_stock_adjustment` | Yes, it saves a pending request and no movement | false |
| "Make an order for 30 sugar for the grocery supplier" | `create_purchase_order` | Yes, it makes a draft order | false |

Proposed by Claude from decision 7, to be agreed:

| Job | Tool | Who |
| --- | --- | --- |
| Goods arrived | `receive_goods` | Staff, manager |
| Approve or reject a request | `decide_stock_request` | Manager |
| Approve an order | `approve_purchase_order` | Manager |
| Change a reorder level | `set_reorder_level` | Manager |
| Add or change a product or a supplier | `save_product`, `save_supplier` | Manager |

## Screens (draft)

| What the user says | Screen | What it shows |
| --- | --- | --- |
| "How much sugar is left?" | None, one sentence | The quantity |
| "What is about to run out?" | Stock table | Product, quantity, reorder level. Low ones are marked with a word as well as a colour |
| "I want to order sugar" | Reorder form | Product, quantity, supplier |
| "Show order 101, I want to approve it" | Purchase-order card | The order's details, with approve and reject |
| "How was the shop this week?" | Dashboard | The week's sales in quantities (the app holds no prices), stock that is low, and what waits for approval |

## Extras (draft)

1. **Alerts (Events).** Need: Moiz doesn't know beforehand that stock is running out (Q2), and wants to know straight away when sugar, ghee or cooking oil gets low (Q18). A staff request also waits for approval. Support, checked 1 January 2027 in the [official table](https://modelcontextprotocol.io/extensions/client-matrix): none listed for Claude on the web or Claude Desktop, webhook for ChatGPT (in step 15 it couldn't subscribe in my account), and the phone apps aren't listed. Fallback: one tool that lists what is new, for "anything new?". Why a plain list of low products isn't enough: Moiz would have to ask, and wouldn't see what is new since yesterday. Running cost: $0 on Cloudflare's free plan at one shop's size (the events queue and a few database rows).
2. **Waiting for the supplier (Workflows).** Need: the supplier sometimes says the goods will come tomorrow (Q3), and Moiz has to remember every order (Q6). After approval, the app keeps the expected delivery date, reminds Moiz when a delivery is late, and closes the order when the goods are received. Why a date column alone isn't enough: a date is like a calendar on the wall, so Moiz would have to ask. A Workflow is like an alarm: it wakes up on the day, checks the order and raises a reminder, even if nobody asks. Limit: where the AI app has no events, the reminder is ready but waits until Moiz asks. Running cost: $0 on Cloudflare's free plan at one shop's size (one Workflow run per approved order). To check while building: how long a run may wait on the free plan.

How an alert reaches Moiz (Yusra's design: Workflow + notification inbox + Web Push):

- **Inbox:** every alert is saved in the database until it is read. "Anything new?" lists them. Proposed by Claude: the reply to the day's sales shows unread alerts too, because Moiz uses the app every night anyway.
- **Web Push:** a free browser notification on Moiz's phone. Decided: not in the first version. After the demo, if the nightly alert isn't enough for Moiz. It needs Moiz's permission and can't be guaranteed (phone offline, permission off).
- **WhatsApp or SMS:** left for later, because it can cost money and needs Moiz's approval.
- **What we tell Moiz:** we don't promise a notification on the phone. We promise that no alert is lost.

Left out:

- **Order draft (Durable Objects):** the Core already keeps a draft order in `purchase_orders` and asks for the manager's approval, so a second place for drafts would add cost and no value.

Drafted by Claude from the interview, to be agreed by Yusra:

- **Resources and prompts:** Moiz talks to the app in plain words and didn't ask for ready-made prompts.
- **Company sign-in (SSO):** a shop with two people has no identity provider.
- **Dedicated database:** one small shop has no rule that asks for it. Shared tables with row-level security are enough.
- **Search by meaning:** Moiz has no supplier documents. The terms come by phone.
- **KV cache:** the data is small, and stock must be correct, not slightly old.
- **Skills:** the reorder rule is a fixed calculation, so the server does it.
- **Queue import from CSV:** the record is a paper register, so there is no file to import.
- **Tasks:** no report here takes long enough, and no listed client supports Tasks yet.
- **Self-serve billing:** there is one client so far, who can be invoiced.
- **Directory listing:** it is built for one shop first.
