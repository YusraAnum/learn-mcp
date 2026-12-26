# Step 09 notes: Generative UI with MCP Apps

Live server: https://learn-mcp-step-09.yusra-mcp-2026.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 2.5 · total 2.5 (from the timestamps of the build chat, breaks over 30 minutes left out)

## Setup

Copied from step 8 on 2026-12-26, then renamed to `learn-mcp-step-09`.

| Resource | Value |
| --- | --- |
| Sign-in database (D1) `learn-mcp-step-09-auth` | `30a6b567-5978-432c-a28b-07bd6470f131`, both auth migrations applied |
| Settings cache (KV) `learn-mcp-step-09-settings` | `157eca9d37f644ada31ac6cc97140db6` |
| Neon `learn-mcp` | `step-09` (`br-lingering-credit-boyjad9e`), from `step-08`, auto-delete off. The project now has all 10 of its 10 branches |
| Neon `stockroom-enterprise` | `step-09` (`br-bitter-haze-bnecgev3`), from `step-08` |
| Hyperdrive `learn-mcp-step-09` | `4a870aafd9844333b9425b257aa49f72`, to `learn-mcp` / `step-09`, as `stockroom_connector`, caching off |
| Hyperdrive `learn-mcp-step-09-enterprise` | `f426280989844f179369497dbc32ca3a`, to `stockroom-enterprise` / `step-09`, as `stockroom_connector`, caching off |

Before any step 9 code: 273 of 273 tests passed, and the typecheck had no errors.

- `compatibilityDate` stays at `2026-12-17`, the newest the installed local runtime supports.
- The test database uses port 15418.
- This step adds no database migration, so it gets no development branches in Neon.

## What I built

Three screens that open in the chat. Each is one React file with everything inside it, served by this Worker.

| Tool | Screen | A prompt that should open it |
| --- | --- | --- |
| `list_orders` | Orders table, with Next and Previous | "Show me our latest orders" |
| `get_sales_summary` | Sales chart: columns by month, bars by product or customer | "How did our sales go month by month?" |
| `open_order_form` (new) | Order form, which saves with `create_order` | "I want to add a new order" |

- **How a button reaches the server:** the screen calls `callServerTool` (`widgets/shared/use-tool-app.ts`), the chat sends the call with the user's own sign-in, and the server checks the user and company again. A screen never sends a company.
- **The files hold no data.** Every company gets the same file; the data comes only from a tool's answer.
- **After a save** the form tells the model, so it doesn't create the same order again. If no answer comes back, the form says the order may or may not be saved.
- **Without screens** every tool still answers in text.
- **Look at the screens without deploying:** `npm run preview:widgets`, then `http://localhost:5179/?widget=sales-chart` (or `orders-table`, `order-form`). It uses made-up data.

Problems found by looking at the screens, now fixed: pale text when the chat was light and the computer dark; the Total column hidden on a phone; month names overlapping on a phone.

## Live test data

- Alice: `alice.step09@example.com`, admin of `lq5HACZhBSvhMC6gk95xHHOf27R1tybS`, on the shared database. Seeded with 452 orders, 13 customers and 16 products, then 3 policies (14 passages) embedded.
- Bob: `bob.step09@example.com`, admin of `WDa6JYN6CfSCskBBXIEsml5WDd7HOD7v`, on the dedicated database (`stockroom-enterprise` / `step-09`). Seeded with the same counts, and his own 3 policies.
- The `tenants` table came with the branch and still gave the dedicated database to step 8's Bob. I removed that one row from the `step-09` branch and placed the new Bob, because a dedicated database takes one company. The old orders stay, and step 8's own branch wasn't touched.

## Live tests

In Claude, signed in as Alice (2026-12-26):

| Prompt or action | Result |
| --- | --- |
| "show me our latest orders" | PASS: the orders table opened, 20 of 452 orders (`claude-orders-table.png`) |
| "how did our sales go month by month?" | PASS: the chart opened, 12 months, 30,516.40 in all (`claude.png`) |
| "I want to add a new order" | PASS: the form opened, and nothing was saved until Save order |
| Save order: 2 Vanilla Syrup 750ml for Mocha House | PASS: SO-2026-0453, 17.80 (`claude-order-form.png`). A separate `list_orders` call found it once, and the total went from 452 to 453 |
| Next in the orders table | Not pressed in Claude. It calls the server the same way Save order does, which worked; tested in ChatGPT below |
| Dark theme | PASS: all three screens matched Claude |

Claude shortens a tall screen and puts "Show more" over the bottom, so the table's buttons appear only after that click.

In ChatGPT, signed in as Bob (2026-12-26). The sign-in database shows Bob allowed ChatGPT for his own company:

| Prompt or action | Result |
| --- | --- |
| "show me the orders from Mocha House dated 2026-12-26" | PASS: the table opened with one order, SO-2026-0443 (`chatgpt.png`). Alice has a second one that day, SO-2026-0453, and it didn't appear |
| "show me our latest orders" | PASS: 20 of 452 orders (`chatgpt-orders-table.png`). Alice has 453 |
| Next in the orders table | PASS: the second page came, ending at SO-2026-0413, and Previous became available (`chatgpt-next-page.png`) |
| "how did our sales go month by month?" | PASS: the chart opened, 12 months, 30,516.40 in all, and "Show the numbers" opened the table under it (`chatgpt-sales-chart.png`) |
| "I want to add a new order" | PASS: the form opened (`chatgpt-order-form.png`). Saving from it was tested in Claude, not here |
| Dark theme | PASS |

Differences between the two: ChatGPT showed each screen in full, with no "Show more". It also drew a second chart and repeated the figures in its own answer, although the tool's description asks the model not to; Claude only described what stood out.

## Practice

Practice: 1 A, 2 B, 3 C, 4 D, 5 A, 6 B, 7 D, 8 C, 9 B, 10 C, 11 D, 12 A, 13 D, 14 C, 15 A

## Reflection

In Step 09, I worked on adding three widgets to my MCP server: an Orders Table, Sales Chart, and Order Form. I tested all three in Claude and ChatGPT using Alice's and Bob's separate company accounts.

**Alice – Claude testing:** First, I tested everything using Alice's account in Claude. The Orders Table showed 20 out of 452 orders, and the Sales Chart showed 12 months of sales with a total of 30,516.40. I also tried creating a new order for 2 Vanilla Syrup 750ml for Mocha House. It was saved successfully as **SO-2026-0453**, with a total of **17.80**. After that, I checked the orders again to make sure it was saved only once. The total number of orders increased from 452 to 453.

**Bob – ChatGPT testing:** After that, I tested Bob's account in ChatGPT. His Orders Table showed 20 out of 452 orders. I searched for Mocha House orders dated 26 December 2026, and ChatGPT showed Bob's order **SO-2026-0443**. Alice's order **SO-2026-0453** did not appear in Bob's results. This was an important test because it showed that Bob could only see his own company's data. I also tried the Next button, and the second page loaded successfully. The Sales Chart worked too and showed the same total of 30,516.40. The Order Form opened, but I only tested saving an order in Claude, not in ChatGPT.

- **What I learned:** Overall, this step gave me a better understanding of how MCP Apps work inside AI chats. I learned that widgets need to work properly, communicate with the server, and keep company data secure.
- **What was hard and how I got past it:** One thing I found challenging was checking that everything worked properly in both apps and that Alice and Bob could only access their own company's data. I tested each widget carefully and also fixed a few design issues, such as pale text when the chat was light but the computer was dark, the Total column disappearing on mobile, and month names overlapping in the chart. I also noticed that Claude sometimes hides part of a long screen behind "Show more", while ChatGPT displays the full widget.
- **What I will learn next on my own:** Next, I want to practise more with React and learn how to build better and more useful MCP Apps.
