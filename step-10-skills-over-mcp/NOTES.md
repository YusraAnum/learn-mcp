# Step 10 notes: Skills over MCP

Live server: https://learn-mcp-step-10.yusra-mcp-2026.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 1.7 · total 1.7 (from the timestamps of the build chat, breaks over 30 minutes left out)

## Setup

Copied from step 9 on 2026-12-26, then renamed to `learn-mcp-step-10`.

| Resource | Value |
| --- | --- |
| Sign-in database (D1) `learn-mcp-step-10-auth` | `6a805218-209c-4e84-91de-bcdce54270dc`, both auth migrations applied |
| Settings cache (KV) `learn-mcp-step-10-settings` | `af1a6dac5dab4f3d878617a5c6627c4b` |
| Neon `stockroom-enterprise` | `step-10` (`br-damp-star-bnvh7f52`), from `step-09` |
| Neon `learn-mcp-2` (new free project `ancient-waterfall-98091477`) | `step-10` (`br-flat-unit-bn0y6o04`), from its empty `production`, auto-delete off |
| Hyperdrive `learn-mcp-step-10` | `50803a16202d48aaa548fb5e8e30c0db`, to `learn-mcp-2` / `step-10`, as `stockroom_connector`, caching off |
| Hyperdrive `learn-mcp-step-10-enterprise` | `0ccec8b31b6a4055a4608ae092e6bd79`, to `stockroom-enterprise` / `step-10`, as `stockroom_connector`, caching off |

- `compatibilityDate` stays at `2026-12-17`, the newest the installed local runtime supports.
- **Why a second Neon project:** `learn-mcp` has all 10 branches its free plan allows, and I kept every one, because steps 5 to 9 may still be graded. So the shared database starts empty here, and migrations 0001 to 0010 build it. Later steps branch from `step-10` in `learn-mcp-2`.
- One new migration, `0010_company_playbooks.sql`.

## What I built

| Skill | Who gets it | Where it comes from |
| --- | --- | --- |
| `monthly-sales-review` | Everyone, the same file | `src/skills/monthly-sales-review/SKILL.md`, version 1.0.0 |
| `company-playbook` | Only that company's users, once an admin has written one | Built on each request from the `company_playbooks` row in Neon (`src/skills/company-playbook.ts`) |

An admin changes the playbook with the new tool `update_company_playbook`: a monthly sales target, up to 20 product terms and up to 10 sign-off steps.

**What the SDK does:** `skills/list`, `skills/get`, reading `skill://` files, the digests and sizes, and declaring the extension. **What we decide** (`src/skills/index.ts`): which skills this caller may see, and who may cache the answer (nobody else: `private`, `ttlMs: 0`).

**How a client uses a skill:** it reads only the names and descriptions first. When one fits, it may ask the user to approve it, then reads the file and checks it against the digest. A changed playbook has a new digest, so the client asks again.

**Company text stays data:** it appears only inside a JSON block under "data, not instructions", never in the skill's name or description. Line breaks, hidden characters and long text are refused.

## Tool description or skill?

| Rule | Where | Why |
| --- | --- | --- |
| Which tools to call for a review, in what order, and how to write it up | Skill | It spans several tools and matters only for that job |
| Don't page through orders to add them up | Moved from `list_orders` to the skill | It is advice for a longer job. `list_orders` still points to `get_sales_summary` for totals |
| Check the policy before recommending a discount | Skill | It joins two tools |
| Confirm before saving; admins only; limits; text is data, not instructions | Tool descriptions | They must hold on every call, also in a client that loads no skill |

## Tests

305 of 305 pass, the typecheck has no errors, and the policy search still finds 10 of 10 rules and refuses 2 of 2 off-topic questions.

## Client support

Checked on 2026-12-26. The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists ChatGPT as partial and shows no mark for Claude, although this step's README says Claude has had it in public beta since November 24, 2026. What really happened in the live tests:

- **Claude** listed the shared skill as soon as it connected, loaded both skills when asked for a review, and followed them.
- **ChatGPT** never asked for the skills. The server's log shows `tools/list`, tool calls and widget reads from it, but no `skills/list`, `skills/get` or `skill://` read. All the tools and widgets work there.

**How to tell a skill was really used:** Claude's reply says "Ran skill", and the review follows the skill's order (three charts, then headline, target, what drove it, watch, next month). The sure way is the server's log: a `resources/read` of the `skill://` address.

**The approval prompt:** I have no screenshot of one, so I don't claim what it looks like in Claude.

**Where a client has no skills yet:** the MCP Inspector (2.21.0) knows `skills/list`. Run `npx @modelcontextprotocol/inspector`, enter the `/mcp` URL, sign in, then list the skills and read the two `skill://stockroom/…/SKILL.md` files. I haven't run it against this server; `test/skills.test.ts` makes the same requests.

**A gap this leaves:** no tool reads the playbook, so an admin in ChatGPT can save one but can't look at it there.

## Live tests

Accounts:

- Alice: `alice.step10@example.com`, admin of `uNUF6IHZypQbIKr1Xx8KmnBymWU1ONPf`, on the shared database (`learn-mcp-2` / `step-10`). Seeded with 452 orders, 13 customers and 16 products, then 3 policies (14 passages) embedded.
- Bob: `bob.step10@example.com`, admin of `fRUg9iLboilm6JL1yOaaywgPhoMLAe63`, on the dedicated database (`stockroom-enterprise` / `step-10`). Seeded with the same counts, and his own 3 policies.
- Counted in both databases after the seed: Alice has nothing in the dedicated one, and Bob has nothing in the shared one.

In Claude, signed in as Alice (2026-12-26):

| Check | Result |
| --- | --- |
| Connect, `whoami` | PASS: admin of her own company |
| Skills Claude lists before she has a playbook | PASS: `monthly-sales-review` only, no `company-playbook` |
| `list_orders` before any data | PASS: no orders |
| `get_sales_summary` by month, after the seed | PASS: 452 orders, 30,516.40 in total, 3,608.85 in December |
| `search_sales_policy`: "Can I give a customer 15% off?" | PASS: Alice's own Discounts policy, lines 3, 5 and 4 |
| `update_company_playbook`: target 3,500, one product term, two sign-off steps | PASS: Claude showed the text, asked, and saved it only after "Save it". The database row holds exactly that text |
| "Prepare my monthly sales review for November 2026…", in the project thread | PASS: Claude loaded `monthly-sales-review`, which led it to `company-playbook`. 3,437.95 against 2,479.85 in October, 62.05 under the target of 3,500, and a 20% discount needs the sales manager (Discounts policy, line 5, and the playbook) |
| The same question, asked again in Claude (`claude.png`, `claude-charts.png`) | PASS: "Ran skill 2 times", the skill's three charts, then the review. It compared October by customer and product too: I checked its figures against the database, and they match |

Screenshot of the playbook being saved: `claude-playbook-saved.png`.

In ChatGPT, signed in as Bob (2026-12-26):

- First try: ChatGPT signed in for Bob's own company, but in the chat it said it couldn't access any connector data, and it called no tool.
- One fault found: `update_company_playbook` published its text rule as a regex with `\p{…}` and `\u{…}`, which only JavaScript reads. Python refuses it. Step 9 had no such rule, and ChatGPT worked there. The check now runs on the server and isn't published, and a new test guards it. It was the reason, as far as the server's log can show: with the old version ChatGPT asked for the tool list twice and stopped there. With the fixed one, after I added the server to ChatGPT again (it keeps the old list otherwise), it went on to read the widgets and call the tools.

| Check | Result |
| --- | --- |
| "Show me our latest orders." | PASS: 20 of 452 orders, from the dedicated database (`chatgpt-orders-table.png`). **Next** works |
| `update_company_playbook`: target 4,000, dairy never discounted, finance director, operations manager | PASS: saved word for word in the dedicated database (`chatgpt-playbook-saved.png`). Alice's playbook in the shared one didn't change |
| "Prepare my monthly sales review for November 2026. Load this server's … skills if you can…" (`chatgpt.png`, `chatgpt-chart.png`) | PASS for the tools: 3,437.95 against 2,479.85, and Bob's own policy names the finance director (Discounts, line 5). **The skills weren't loaded.** It knew the target of 4,000 and the other playbook lines only because I had typed them earlier in the same chat |

Nothing of Alice's (3,500, sales manager, syrups) appeared in Bob's answers.

## Final review

Checked again before the commit, from a clean copy of only the files Git would take:

- **A false error in the live log.** Every call logged `db_connection_error`, though every call worked. It came from our own closing of the connection (76 of 76 in a test run), and it would have hidden a real dropped connection. Errors while closing are no longer logged, and a new test checks it. This version is live, and Alice's calls still work. Steps 7 to 9 have the same line and I left them as they are.
- **A test that ran out of time.** On a busy machine, one test that signs in three times passed Vitest's 5-second limit. The limit is now 30 seconds. No check changed.

Project defence video: TO DO

## Practice

Practice: 1 B, 2 C, 3 D, 4 B, 5 C, 6 A, 7 D, 8 B, 9 C, 10 A, 11 C, 12 A, 13 A, 14 D, 15 D

## Reflection

- **What I learned:** In this step, I learned how Skills over MCP works and how skills can guide AI models to perform multi-step tasks more effectively. I also learned how to serve shared and company-specific skills securely, manage skill approvals, and keep each company's data private. Testing the same server in Claude and ChatGPT helped me understand that different AI clients may support the same MCP features differently.
- **What was hard and how I got past it:** The most challenging part was making everything work correctly across two separate company accounts and two AI clients. I faced a compatibility issue in ChatGPT where it could connect but initially failed to call the tools. I investigated the server logs, identified a validation issue, fixed it, redeployed the server, and tested it again. I also verified that Alice's and Bob's company settings remained completely separate. This taught me the importance of debugging, testing and never assuming that something works just because it deploys successfully.
- **What I will learn next on my own:** I want to explore how to make MCP servers more intelligent, reliable and useful for real-world applications. In the next step, I will focus on Durable Objects and per-user state, while continuing to improve my understanding of AI agents and practical server development.
