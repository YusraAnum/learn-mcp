# Step 21: moiz-stockroom-inventory

The app's name is `moiz-stockroom-inventory`. Its Worker is `learn-mcp-step-21`, as the bootcamp asks.

Live `/mcp` URL: https://learn-mcp-step-21.learn-mcp-4.workers.dev/mcp

**Who did what.** The client interview, its questions, the product choice and the design decisions are Yusra's, who designed and directed this app and reviews every change. The code is written with Claude, as the bootcamp asks.

## Where it stands

- **1 January 2027, a clean base (prompt 3).** The sales code of step 20 is gone: orders, charts, search, skills, imports, reports, tasks, events and billing. What stayed: sign-in, companies and roles, confirmations, the audit log, rate limits, the widget parts and the test setup. Six tools are left: `whoami`, `list_my_companies`, `list_company_members`, `invite_member`, `remove_member`, `list_audit_log`.
- **1 January 2027, tables and core tools (prompt 4).** Migrations `0004_stock.sql` and `0005_partial_deliveries.sql` make the six tables below, and there are 17 new tools for stock, products, suppliers and orders. Two made-up shops, `sample-kiryana` and `sample-bakery`, are in the Neon project (`npm run db:seed:prod`). Both sell sugar, so a leak between them would show. No number in them is Moiz's.
- **1 January 2027, the first screen (prompt 5).** The stock table opens with `get_low_stock_products`. Looked at in the preview (`npm run preview:widgets`) at phone width, light and dark, with a search, no result, nothing low, a database error and a chat app that lets screens call nothing. That found one bug: the search did nothing, because the frame a screen runs in blocks forms. Not seen yet in Claude, ChatGPT or on a real phone.
- **1 January 2027, the second screen.** The reorder form opens with `open_reorder_form`, for one product, and saves through `create_purchase_order`. Looked at in the preview at phone width: a changed quantity, an empty form, a product without sales, and a lost connection.
- **Roles:** the shop's manager is `admin` and staff are `member`, the two roles the sign-in database already has.
- **Events and the Workflow come back with the two extras (prompt 6),** taken from step 20 and adapted to stock, so no unused code waits here until then.
- **Resources:** a new D1 database, `learn-mcp-step-21-auth`, for sign-in. A new Neon project, `moiz-stockroom-inventory` (Ohio, Postgres 18), for the shop's data, with all ten migrations applied and no problem found by the role check. The Worker reaches it through its own Hyperdrive config, `learn-mcp-step-21`, with query caching off. First deployed on 1 January 2027. Nothing is shared with step 20, which stays as it was.
- **1 January 2027, the first test in Claude (web), by Yusra, with made-up goods in a test company.** What happened:

   | Said or done | Result |
   | --- | --- |
   | "How was the shop this week?" | The dashboard opened with its four parts. Claude advised reordering sugar and oil that order 3 already held: fixed the same day (decision 20) |
   | "What should I order today?" after the fix | The stock table opened, each product with its open order. Claude: "You don't need any new orders today", approve order 3 first |
   | "Show order 3, I want to approve it", then one tap on Approve | The card asked again, with the supplier and both quantities. The record still said "waiting" |
   | Confirm approval | Approved. The history shows who and when |
   | "Approve order 3" again | Refused, one approval in the history |
   | "I want to order sugar" | The form suggested 31: 14.3 a day × 5 days = 71.5, minus 41.4 left when the goods arrive (10 + 60 − 28.6) |
   | "Today 2 sugar were sold" (decision 21) | Nothing saved: the shop has no "sugar", did you mean "Sugar 1 kg"? After a yes, 8 left, and the same answer listed the new alerts: sugar, oil and milk low, order 2 late, a request waiting |
   | "Ok, I have seen all the alerts" | Five marked as read. Claude still named the two things to do: phone about the late order, decide the request |
   | "Today 1 more Sugar 1 kg was sold" | 7 left, and no new alert. Corrected on 2 January 2027: this said that Claude saved without asking. The audit log shows that the server asked, and that the yes came 9 seconds later, most likely in Claude's own form, which closes after the answer (decision 24) |
   | "Order 20 Chips from Sample Snacks", then "Approve order 4. The supplier said the goods come today" (decision 22) | Order 4, expected 1 January. Corrected on 2 January 2027: this said that Claude saved without asking. The audit log shows that the server asked, and that the yes came 11 seconds later, most likely in the form too (decision 24). In Cloudflare its run sleeps until 2 January, 9:00 in Pakistan. The result of that morning is still to come |

   Not tried there yet: saving an order from the form, the helper's account, a phone, and ChatGPT.
- **1 January 2027, staging and the pipeline (prompt 7).** Staging is a second copy of the app, https://learn-mcp-step-21-staging.learn-mcp-4.workers.dev/mcp, with its own D1, its own Neon project, Hyperdrive config and secrets, and only the two made-up shops. It is there to catch what tests on an empty database can't: a migration that doesn't fit old records or touches other data, and an app that runs before or after its database changed. A separate Neon project, because in step 18 a review found that staging and production had the same database owner password. A push to `main` runs the tests, builds once and deploys to staging. The live app gets that same build only after Yusra approves it in GitHub (`RELEASE.md`, `.github/workflows/step-21.yml`). Known limit: the Cloudflare token can't be limited to one Worker, so GitHub's rules (only `main`, and the approval) protect the live app.
- **1 January 2027, the first release through the pipeline.** Commit `9b409da`. The first run stopped at staging, before the live app: Cloudflare refused the token saved in GitHub (error 9106), because something else had been pasted in its place. After a new token value the second run passed on staging, waited, and went live when Yusra approved it: version `28efc403`, 314 tests passed on GitHub too, smoke check passed. No app code or database change in it. The way back was `f0ff82c0`. Not done for this release: a signed-in check on staging that no shop sees another. It is due before the next one.
- **2 January 2027, the confirm card (decision 24).** Looked at in the preview at phone width, light and dark: saved, not saved, a card that was already used, and a chat app that lets screens call nothing. On staging, Claude (web) asked with its own form ("Type save to confirm") and waited, although the sentence said "save kar do". So in Claude the form is the yes, and the card is for apps without forms. Still to check: ChatGPT, and that it keeps the card's token from its model.
- **2 January 2027, a second order asks first (decision 20).** Commit `3c6c05b` is on staging, where the pipeline put it after every check passed. The live app doesn't have it yet.
- **2 January 2027, ChatGPT saw no tools.** It signed in and read the tool list, but the chat had no tool. The likely cause: the rule against hidden characters in names was shown in the list as a JavaScript pattern, which other languages can't read. Claude could, so Claude had shown no problem. The rule now runs only in the server. To be confirmed in ChatGPT.
- **Checks:** 327 tests pass, and the typecheck, build and architecture check pass.

## Architecture

```mermaid
flowchart TD
  U["Moiz or his helper<br/>Claude or ChatGPT"] -->|"/mcp, with a token"| W["Worker learn-mcp-step-21<br/>sign-in check, limits, company and role"]
  U <-->|"sign-in page"| A["Better Auth"]
  A --- D1[("D1<br/>sign-in data only")]
  W --- A
  W -->|"count each user's calls"| DO["Durable Object<br/>rate limits"]
  W --> T["Tools"]
  T --> UI["Screens: stock table, reorder form,<br/>order card, confirm card, week"]
  T -->|"forTenant(): the company is set<br/>for each transaction"| H["Hyperdrive<br/>query caching off"]
  H --> N[("Neon Postgres<br/>row-level security forced")]
  T -->|"an order is approved"| WF["Workflow<br/>sleeps until the delivery day"]
  WF -->|"still late: an alert"| H
```

A change takes two steps. The tool first checks the input and the role, and returns a question with a sealed token that works once, for the same user, company and change. Only the yes in the form, or the tap on the card, saves it. `ARCHITECTURE.md` has the rules for which file may do what.

## Setup

For a new copy of this app, in new Cloudflare and Neon accounts:

1. `npm install` in this folder.
2. Make a D1 database for sign-in, and put its ID in `environments.ts`. Apply `migrations/` to it.
3. Make a Neon project. Put the owner's direct address in `.env.production` (see `.env.example`), then `npm run db:migrate:all:prod` and `npm run db:roles:prod`.
4. Make the Hyperdrive config for the role `stockroom_connector`, never the owner, with query caching off, and put its ID in `environments.ts`.
5. Set the two secrets named in `.dev.vars.example`, each with its own value, in your own terminal.
6. Do the same for staging, with its own database, project and secrets.
7. Release as `RELEASE.md` says. Then add the `/mcp` address in Claude or ChatGPT as a custom connector, sign in and choose the shop.

## Limits

- **No prices**, so no revenue, profit or stock value.
- **No notification on the phone.** An alert waits in the app until somebody asks or records the day's sales.
- **The app is only as right as its entries.** A sale nobody records isn't in the stock. A count corrects it.
- **Sales are recorded once a day**, so during the day the stock shown is higher than on the shelf.
- **Expiry dates aren't tracked.** An expired packet is reported when somebody finds it.
- **It needs the internet and an AI app** on the phone. There is no offline mode.
- **The AI can mishear a number.** That is why nothing is saved before the person has seen the quantities and said yes.

## Demo script

Draft, under three minutes, in a test shop with made-up goods. Yusra changes it to her own words.

| Time | Say to the app | Show |
| --- | --- | --- |
| 0:00 | | The problem in one sentence: a paper register, and a customer who leaves because the sugar ran out |
| 0:20 | "Kya kya khatam ho raha hai?" | The stock table, the most urgent first |
| 0:45 | "Aaj 4 cheeni aur 3 ghee bik gaye." | The question with the quantities. Nothing is saved before the yes |
| 1:15 | "Tel mangwana hai, kitna mangwaun?" | The reorder form, and what is already ordered |
| 1:45 | As the helper: "Order 3 manzoor kar do." | It is refused: only the manager approves |
| 2:05 | As the manager: "Order 3 dikhao." | The order card, then the approval |
| 2:35 | "Is hafte dukaan kaisi chali?" | The week |

## Price

To be decided by Yusra, after the demo with Moiz.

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

11. **More sold than the record has: save it, with a warning.** The record shows 10 packets of sugar and the helper reports 15 sold. The app shows the difference and asks the helper to check the entry. After a yes it saves the 15, and the stock becomes -5. Refusing the sale would leave the history wrong, and quietly setting the stock to zero would hide the 5 packets. The product is then marked "count needed", so Moiz sees it. He counts the shelf, and the difference becomes a separate entry. Old entries are never overwritten. (Claude changed one detail: the question comes before the saving, because an entry can't be taken back.)
12. **An order can arrive in parts.** Received and pending quantities are tracked separately. If 30 packets are ordered and 28 come, 28 are added to the stock and the order becomes "partially received", with 2 still to come. The 2 can be received later on the same order, or Moiz cancels them if the supplier can't bring them. The order is complete only when everything has been received or Moiz has cancelled the rest. Why: Moiz doesn't have to write a new order each time, the whole history of the order stays in one place, and it is clear what the supplier still owes.
13. **The stock screen is sorted by urgency.** Out of stock comes first, then low stock, then products near their reorder level, then the rest. Every product shows four things: its name, the available quantity, the reorder level and a status. It is made for an Android phone: cards, big numbers, a clear status, a search, and more details only on a tap. Why: Moiz should see at once which product needs action first, without reading the whole list.
14. **The reorder form suggests a quantity, and Moiz can change it.** The form shows the available stock, the reorder level, the daily sales and a suggested quantity. The final order goes ahead only after Moiz approves it. The reorder level says when to order, not how much. Example: 3 days of stock at 15 a day, with 16 on the shelf, is 15 × 3 − 16 = 29. The 29 is only an example: a real suggestion must also consider the supplier's delivery time, the safety stock and the stock Moiz wants to keep. Decision 15 adds them.
15. **The suggested quantity counts the delivery time and the safety stock.** The app considers the supplier's delivery time, the average daily sales, the current stock and the safety stock. Filling the stock up to the reorder level is not enough: the app also works out the risk that the stock runs out while Moiz waits for the delivery. Moiz can change the quantity. Example: 16 packets left, 15 sold a day and 2 days of delivery means 30 would sell, so 14 could be missed.
16. **The order card shows everything before Moiz decides, and one tap never approves.** One card for the phone holds the products and quantities, the supplier, the order date, the expected delivery, who prepared it, the current stock, the daily sales, the reorder level and the order's history. Approve and Reject each open a separate confirmation that repeats the supplier and the quantity, with its own "Confirm approval" button and a way back. Only Moiz may approve. Every approval and rejection is recorded, with who and when. A double tap or a repeated request must not approve twice. Why: Moiz gets the full information, and an accidental tap can't approve an order.
17. **The dashboard shows the week in four parts, each for one decision.** It is simple and made for the phone, and each part opens to show its details.

   | Part | What it shows | What Moiz decides |
   | --- | --- | --- |
   | Sold this week | The quantity of each product | What sells most, and what to order soon |
   | Low stock | The stock and the reorder level | What to order now |
   | Goods in and damaged | What came from suppliers, what was damaged or expired, and requests that wait | Which delivery to check, which request to approve or look into |
   | Purchase orders | Waiting, approved, partly received and late orders | What to approve, and which supplier to follow up |

   The app holds no prices or costs, so it shows the shop's activity in quantities and never profit, revenue or financial performance.

18. **The first version has two settings for each product: the reorder level and the supplier's delivery time.** Each shop sets its own, and none is hard-coded for one shop. A kiryana store may use 45 packets of sugar and 2 days, a bakery 10 bags of flour and 7 days. Only the owner (admin) changes them. The helper can see them but not change them. Every change is recorded: who, when and what. The safety stock is left for a later version, because an extra quantity for every product would make the start harder. The two settings give the warning, but a good order quantity also needs the daily sales and the current stock, so the app starts simple and the calculation stays complete.

How the code does decision 18: `set_reorder_level` takes the two numbers, and the level is now set directly instead of worked out. The delivery time is the column `delivery_days` (`supplier_lead_time_days` in the decision). `get_reorder_settings` shows the settings and their changes to everyone in the shop. Each change is a row in `reorder_changes` (migration 0007), written together with the change itself, and it can't be edited or deleted. This replaces the formula in decision 4 and the safety stock in decisions 14 and 15: the suggestion for 16 packets left, 15 sold a day and 2 days of delivery is now 45 instead of 60. Added by Claude, to be agreed: when the manager sets a level below the sales of the delivery days, the question says that the alert can come too late.

19. **A suggested order covers the supplier's delivery time and a safety buffer, not a fixed 3 days.** Example: a bakery uses 3 bags of flour a day and its supplier comes every 7 days. An order for 3 days is 9 bags, so the last 4 days would have no flour. With 7 + 3 = 10 days it is 30 bags. The quantity is worked out from the product's average daily use and the delivery time. The buffer is 3 days by default, and the owner can change it. The stock that exists and the goods already ordered are taken off. The owner approves the final order. Why: there is still stock when the supplier is late.

How the code does decision 19: the buffer is one number for the whole shop, set with `set_buffer_days` (owner only, it asks first) and shown to everyone by `get_shop_settings`. Each change is a row in `buffer_changes` (migration 0008) with who and when, and the newest row is the setting in use. Chosen by Claude, to be agreed: what is taken off is the stock that will be left when the goods arrive, not the stock of today. With 21 bags on the shelf, all 21 are used in the 7 days of waiting, so the suggestion stays 30. Taking off the 21 of today would give 9, the same gap as before. For sugar (16 left, 15 a day, 2 days) the suggestion is now 15 × 5 − 0 = 75. Without a delivery time, only the buffer days count. This replaces the 3 days in decisions 14, 15 and 18.

20. **The app says what is already ordered, before anyone orders again.** Found in the first test in Claude on 1 January 2027: the dashboard showed order 3 (60 packets of sugar and 40 bottles of oil) waiting for approval, and Claude still advised reordering sugar and oil. Following that would order both twice and leave too much stock. Claude should check the pending order first and say that it already holds the sugar and the oil, so Moiz reviews and approves that order instead of writing a new one.

How the code does decision 20: the text that the model read said only "1 waits for approval", without the goods. Now every stock line carries `openOrders`, the goods still to come with their order number. `get_stock_level`, `get_low_stock_products`, `show_week_dashboard` and `open_reorder_form` all say it, and the stock table and the dashboard show it beside the product. Known limit at that time: the words guide the model and can't force it.

**Decision 20, second part. A second order for the same goods is neither written silently nor refused.** Yusra's decision, 2 January 2027, after evaluation prompt 4: a helper asked for 30 sugar, 60 were already in order 3, and order 4 was written at once. In her words, the app first says that sugar is already ordered, shows the quantity and the status of that order, and then asks for a yes to the new one, so that there is no double order and no wasted money. A refusal would be wrong, because a shop sometimes does need more.

How the code does it: the server asks now, not the model. `create_purchase_order` looks for open orders with the same goods. If there is one, it goes through the same confirmation as every other change (`alreadyOrdered()` in `src/tools/purchase-orders.ts`), with the quantity still to come, the supplier, and whether the order waits, is expected or is late. A first order is still written without a question. The reorder form shows the same question. Added by Claude: the question before an approval names the other open orders too, because the one who writes the order is often the helper, and the manager is the last one who can stop a double order.

21. **One alert, until the stock was refilled.** Yusra's rule, 1 January 2027. An alert is made when the stock first comes to the reorder level or below. It isn't repeated while the product stays low. A new one comes only after the stock was refilled and ran low again. If the last alert is still unread by then, that same alert is used again instead of a second one. Example, with a level of 45: Monday 45, an alert. Tuesday 31 and Wednesday 17, nothing new. Thursday refilled to 80, so the cycle starts again. The next time it is 45, a new alert. So Moiz isn't told the same thing again and again, and no new shortage is missed.

How the code does decision 21: migration 0009 makes the table `alerts`. At the end of every change to the stock, the catalog or an order, in the same transaction, the server compares what needs attention with the alerts that are open (`src/tools/alert-rules.ts`), so no tool can forget it. Two unique indexes keep the rule in the database as well. The same rule covers orders and stock requests that wait for the manager, and late orders. `list_alerts` shows what is unread, and the reply to the day's sales ends with it. Chosen by Claude, to be agreed: only the manager can mark an alert as read (`mark_alerts_read`), and only by saying so, because showing a list doesn't prove that anybody read it. An order or a request that the manager decided counts as read. A product that never had stock makes no alert.

22. **A late delivery is brought up the next morning, and then every 2 days.** Yusra's rule, 1 January 2027. If the goods were expected on 3 January, the reminder comes on the morning of the 4th: by then the order is really late, and Moiz has the whole day to phone the supplier. If they still haven't come, it comes again on the 6th, the 8th and so on, because the supplier often says "tomorrow" (Q3). It stops when everything has come or the manager cancels the rest. While the last one is unread, no second one is made, as in decision 21.

How the code does decision 22: approving an order starts one Workflow run for it (`src/reminders/`). The run sleeps until 9 o'clock in Pakistan on each of those mornings, looks at the order and refreshes the alerts, even if nobody recorded anything that day. The rule itself is with the other alert rules, so a sale recorded that morning can't make a second alert. Chosen by Claude, to be agreed: 9 o'clock; an approval without a date takes today plus the products' delivery days, as the order card already did; a date more than a year away is refused. The run acts for the shop and not for the manager who approved, so it goes on if that person leaves, and the audit log names it `system`. Known limits: an order whose products have no delivery days and no date can't be late, and the question before the approval says so. Orders approved before this version have no run, so they are noticed at the next change in the shop. A run ends after 180 mornings, about a year. No message goes to Moiz's phone: the reminder waits in the inbox.

23. **The news says what the matter is, and the rest stays behind the sign-in.** Yusra's choice, 1 January 2027, from three: only an alert number, the matter with its figures, or everything with the supplier and the phone number. She chose the middle one: "Sugar 1 kg is low: 8 left, level 45". With only a number, Moiz would have to open the app to learn what is wrong. With the supplier's phone and the order's details, a message in the wrong hands would be a risk to privacy and security.

How the code does decision 23: an AI app that supports MCP events asks the server what is new (`events/poll`, `src/events/`), with the user's own sign-in. There are four events, one for each kind of alert: `stock.low`, `order.waiting`, `delivery.late` and `request.waiting`. The events are the alerts themselves and no second list, so the inbox and the news can't disagree. Each alert has a place in the shop's list (migration 0010), given out under the same lock as the change, so an app that asks "what came after place 7?" misses nothing. What was read or refilled in the meantime isn't sent, because "sugar is low" would be untrue. An app without events loses nothing: `list_alerts` shows the same alerts.

Chosen by Claude, to be agreed: **no webhooks.** With a webhook the server sends the news to an address that the app gives. In step 15 ChatGPT, the only listed app that uses them, couldn't subscribe, so nobody could use it today. It would also need a queue, stored signing keys and a door to outside addresses, which the security rules of this server don't allow now. If a client needs it, step 20 has the code, and the architecture rule would be changed first, in a commit of its own. The events also differ from the examples in the bootcamp's table (`po.approved`, `delivery.received`): the manager does those things himself, so they are no news to him.

Still the same for every shop: "today" is the day in Pakistan.

How the code does decision 17: one read-only tool, `show_week_dashboard`. Added by Claude, to be agreed: the week is today and the 6 days before it, compared with the 7 days before those. There is no total over all products, because packets, bottles and kilos don't add up. Each product also shows for about how many days its stock lasts. If sales were recorded on fewer than 7 days, the screen says so, because the figures may then be too low. An order is late from the day after its expected date. Damaged goods count when Moiz has approved them; before that they stand under "waiting". Only low stock and late orders are red, so that they stand out. Returns and count differences aren't in the "damaged" figure; `list_stock_history` shows them.

How the code does decision 16: `get_purchase_order` opens the card. The Approve button calls `approve_purchase_order`, and the server answers with the question and a token that is sealed to this order, user and decision, works once and ends after 5 minutes. Only the confirmation sends it back, so the rule is in the server and not only on the screen. The helper sees the card without the buttons, and the server refuses the helper too. Changed by Claude, to be agreed: the way back says "Go back" and not "Cancel", because "Cancel" could be read as cancelling the order. The expected date is today plus the longest delivery time of the products; it is an estimate, and the confirmation shows it. An order is never edited, so its history holds only the writing, the decision, the deliveries and the cancelled rest. For the writing it has the day, without the time.

How the code does decision 15: the sales of the wanted days + the safety stock − what is left when the goods arrive. Yusra's first sum was 15 × (2 + 3) − 16 = 59. Claude proposed two changes, to be agreed. The safety stock (15) is added, as the decision says. And what is left is never below 0, because packets that were not there were not sold, so they need not be bought again. That gives 45 + 15 − 0 = 60. The form warns about the 14 in words. `set_reorder_level` now also saves the delivery days and the safety stock (migration 0006). A product without them gets a suggestion for the days alone, and the form says what is missing.

How the code does decision 14: one function, `suggest()` in `src/tools/reorder-form.ts`, holds the sum, so it is easy to change. Added by Claude, to be agreed: the daily sales are the average of the last 7 days on which the shop recorded any sales, goods already ordered (also orders that wait for approval) are taken off, and without recorded sales the quantity stays empty. "Enough for a week" in the chat changes the 3 days.

How the code does decision 13: the server decides the order, so the screen and a text answer agree. "Count needed" (decision 11) stands above "out of stock", because that number is known to be wrong. "Critical" is a third of the reorder level or less, which fits Yusra's example (ghee 5 of 15 is critical, sugar 16 of 45 is low). Chosen by Claude, to be agreed: "getting low" means at most a quarter above the reorder level, and within a group the emptiest comes first, so sugar (16 of 45) stands above oil (8 of 20). The screen opens with what needs attention, and one button shows all products.

How the code does decision 12: the received quantity isn't stored on the order. It is the total of that order's entries in `stock_movements`, so the order and the stock can't disagree. Pending is ordered minus received. If more comes than was ordered, it is saved as it came, with a warning.

How the code does decision 6: the confirmation is the key. Each yes is sealed for exactly one list of sales and works once, so a repeated request can't count twice. The question is built from the stock as it is now. If a colleague records the same sale in between, the first yes no longer fits and the app asks again.

Made by Claude while building, to be agreed by Yusra:

- **Opening stock** is the first entry of a new product ("count difference", reason "Opening stock").
- **After an approval,** the entry carries the name of the person who reported the goods. The request keeps the name of the person who approved it.
- **A rejected order** can't be approved later, and an order can't be edited: reject it and write a new one.
- **A product can't be renamed or deleted,** because its history hangs on it.
- **"Today" is the day in Pakistan,** not in UTC.

24. **What the AI heard and what the person agreed to are not the same thing.** Yusra's principle, 1 January 2027. It came up because order 4 seemed to be approved without a question. That was probably a misreading by Claude, who wrote these notes: on staging, Claude (web) shows a form and waits. The gap was real all the same, for apps without forms. The AI can hear 40 for 14. So every change that needs a yes, for stock and for approvals alike, opens a card with the quantities or the order and a button, and only that tap saves it. Before, the token that saves was given to the model, which was asked to wait for a yes. Now the model never gets it. Yusra chose this over a yes in words, which would let Moiz do everything by voice: he can still speak the sales, but he taps to save. An order that waits for approval and a request for damaged goods still need no tap, because a manager decides on them anyway. A new product with an opening stock now asks too.

## Tables

Every table below also has `org_id`, and it is part of every key.

- `products`: name, unit, reorder level, delivery days, usual supplier. No stock number: that is the total of `stock_movements`.
- `reorder_changes`: one line per change of a product's reorder level or delivery days, with who and when (decision 18).
- `buffer_changes`: one line per change of the shop's safety buffer, with who and when. The newest is in use (decision 19).
- `alerts`: one line per alert, about one product, order or request, with when it started, when it ended, and who read it and when (decision 21), and its place in the shop's news (decision 23).
- `stock_movements`: the dated entries from decisions 1, 2 and 5.
- `suppliers`: name, phone number.
- `purchase_orders`: one line per order, with the supplier, the dates, who wrote it, who decided, and its status (waiting, approved, rejected, partially received, received, closed).
- `purchase_order_items`: one line per product in an order, with the quantity. One order has many items (one-to-many), so they can't share one row.
- `stock_requests`: a damaged, expired or count-difference report from staff, with its status, and who decided it and when.

For now a product has one usual supplier, kept in `products`, which fits Q6. If Moiz says that one product can come from several suppliers, this becomes a table of its own.

## Tools

| What the user says | Tool | Changes data? | `readOnlyHint` |
| --- | --- | --- | --- |
| "Today 15 sugar and 10 oil were sold" | `record_daily_sales` | Yes | false |
| "How much sugar is left?" | `get_stock_level` | No | true |
| "What is about to run out?" | `get_low_stock_products` | No | true |
| "5 packets of ghee broke" (staff) | `request_stock_adjustment` | Yes, it saves a pending request and no movement | false |
| "Make an order for 30 sugar for the grocery supplier" | `create_purchase_order` | Yes, it makes a draft order | false |

Added by Claude from decision 7, to be agreed:

| Job | Tool | Who |
| --- | --- | --- |
| Goods arrived | `receive_goods` | Staff, manager |
| Approve or reject a request | `decide_stock_request` | Manager |
| Approve an order | `approve_purchase_order` | Manager |
| See how the week was (decision 17) | `show_week_dashboard` | Staff, manager |
| Cancel what the supplier can't bring (decision 12) | `cancel_order_remainder` | Manager |
| Change a reorder level or delivery time (decision 18) | `set_reorder_level` | Manager |
| See them, and who changed them | `get_reorder_settings` | Staff, manager |
| Change the safety buffer, or see it (decision 19) | `set_buffer_days`, `get_shop_settings` | Manager changes, staff see |
| "Anything new?", and mark it as seen (decision 21) | `list_alerts`, `mark_alerts_read` | Everyone sees, manager marks |
| Add or change a product or a supplier | `save_product`, `save_supplier` | Manager |
| "Why is there less sugar?" (Q14, Q16) | `list_stock_history` | Staff, manager |
| "What waits for my approval?" | `list_stock_requests`, `list_purchase_orders` | Staff, manager |
| "What did I order last time?" (Q7) | `list_purchase_orders`, `get_purchase_order` | Staff, manager |
| "What is the milk supplier's number?" (Q6) | `list_suppliers` | Staff, manager |

## Screens

| What the user says | Screen | What it shows |
| --- | --- | --- |
| "How much sugar is left?" | None, one sentence | The quantity |
| "What is about to run out?" | Stock table (built) | Product, quantity, reorder level and status, the most urgent first. The status is a word as well as a colour |
| "I want to order sugar" | Reorder form (built) | Product, stock, reorder level, daily sales, delivery time, a warning if it may run out first, suggested quantity, supplier |
| "Show order 101, I want to approve it" | Purchase-order card (built) | Products, quantity, stock, daily sales, reorder level, supplier, dates, who prepared it, history; for the manager approve and reject, each with a confirmation |
| "Today 14 sugar were sold", "Approve order 101", or any change that needs a yes | Confirm card (built) | What is about to be saved, word for word, with the button that saves it and one that doesn't |
| "How was the shop this week?" | Dashboard (built) | Four parts: sold this week in quantities (the app holds no prices), low stock, goods in and damaged, purchase orders |

## Extras (draft)

1. **Alerts (Events).** Need: Moiz doesn't know beforehand that stock is running out (Q2), and wants to know straight away when sugar, ghee or cooking oil gets low (Q18). A staff request also waits for approval. Support, checked 1 January 2027 in the [official table](https://modelcontextprotocol.io/extensions/client-matrix): none listed for Claude on the web or Claude Desktop, webhook for ChatGPT (in step 15 it couldn't subscribe in my account), and the phone apps aren't listed. Fallback: one tool that lists what is new, for "anything new?" (built: decision 21). Why a plain list of low products isn't enough: Moiz would have to ask, and wouldn't see what is new since yesterday. Running cost: $0 on Cloudflare's free plan at one shop's size (a few database rows; the queue that was planned isn't needed). Built with poll only: decision 23.
2. **Waiting for the supplier (Workflows).** Need: the supplier sometimes says the goods will come tomorrow (Q3), and Moiz has to remember every order (Q6). After approval, the app keeps the expected delivery date, reminds Moiz when a delivery is late, and stops when everything has come or the rest is cancelled. Why a date column alone isn't enough: a date is like a calendar on the wall, so Moiz would have to ask. A Workflow is like an alarm: it wakes up on the day, checks the order and raises a reminder, even if nobody asks. Limit: where the AI app has no events, the reminder is ready but waits until Moiz asks. Running cost: $0 on Cloudflare's free plan at one shop's size (one Workflow run per approved order). Checked while building, 1 January 2027: on the free plan a run may sleep for up to 5 years, and sleeping runs don't count towards the 100 that may run at once ([limits](https://developers.cloudflare.com/workflows/reference/limits/)). Built: decision 22.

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
