# Step 19 notes: Generative UI dashboard

Live server: https://learn-mcp-step-19.learn-mcp-3-a02.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 4.3 · total 4.3 (from the timestamps of the build chat)

The design is in `plan.md`, the 20 test prompts with their results in `evals/dashboard-pass.md`, and the widget library in `widgets/library/README.md`.

## Setup

Copied from step 18 on 2026-12-28, with one Worker, D1, KV, queues, Hyperdrive configs (caching off), Workflow and secrets of its own in the Cloudflare account `learn-mcp-3`, and its own branch in each of the two Neon projects. The live version is 1.1.3 (`41b12a5a`).

## What I decided, and why

- **The model picks the parts, not the layout.** `show_sales_dashboard` takes a period and up to four parts: cards, trend, products and customers. One question gives one screen that fits it, and every screen looks the same.
- **A forecast has its own tool and screen.** It is the average of the last three finished months, it is called an estimate, and its bars are only outlined, so nobody takes it for real sales.
- **All eight screens are built from one small library** (cards, table, chart, form, report).
- **The company still comes only from the sign-in.** No dashboard input names a company or a user.
- **The server never judges an unfinished month against the target.** It counts only full months that are over.

## Where generative UI worked, and where a fixed UI is better

It worked for open questions. "How did we do last quarter?" opened the full dashboard, and "Who are our best customers, and which products sell most?" opened only those two lists, without any menu.

A fixed screen is better where the steps are always the same: entering an order, checking a draft and approving a report. There the user needs the same fields and buttons every time. A page that somebody opens every morning is also better fixed, because the model can choose another view for the same question.

## Results

- 20 prompts by hand: 19 of 20 in Claude (Alice) and 19 of 20 in ChatGPT (Bob) at the first try. Prompt 4 passed in Claude at first and failed when I asked it again. The prompts that failed (4 and 6 in Claude, 8 in ChatGPT) pass on 1.1.3.
- The failures came from tool descriptions that competed with each other. `answer_business_question` offered itself for "any question about sales figures".
- 609 of 609 tests, typecheck and architecture check pass on my computer.
- On the live server, version 1.1.3: tenants 6 of 6, oracle 11 of 11, browser 12 of 12 (the older screens; I looked at the new ones by hand) and smoke 4 of 4.

## What is not perfect

- **Clear on the draft screen doesn't work in ChatGPT.** The server asks for a yes, but the question never reaches the screen. Nothing is changed, and the screen says what to write in the chat instead, which works. I don't know the cause. Submit uses the same way, and I didn't try it there. In Claude, Clear works.
- The description of `compare_designs` still sends the model to `answer_business_question` for real sales figures. It should name the screens instead. I found it in the final review and left it, because a change there needs another round of testing by hand.
- ChatGPT kept old tools and screens after a deploy. A new connector to the same address got the new ones.
- The same question can still get another screen, and one pass doesn't prove that it always will. I have no Claude API credits to repeat each prompt many times.
- The sample data has orders dated up to the end of December 2026. A question for the whole year counts them, so its total is higher than one that stops today.
- One test (8 orders at the same moment) failed in two of my full runs, once together with the test on a queue that is down. The log of the second run shows why: with two test runs side by side on my computer, an order waited longer than the database's 3 second limit, and the server refused it. Run alone on the same code, that half passed completely (288 of 288).

Screenshots: `claude.png` and `chatgpt.png`, each with two questions that opened two different screens: the sales dashboard and the forecast.

## Practice

Practice: 1 A, 2 B, 3 C, 4 A, 5 C, 6 D, 7 C, 8 C, 9 A, 10 D, 11 B, 12 A, 13 A, 14 D, 15 B

## Reflection

**What I learned:** I learned how Generative UI works and how the model can choose the right dashboard widgets based on what the user asks. I also understood the importance of keeping the UI simple, reusable and secure, while making sure the server controls access to company data.

**What was hard and how I handled it:** The most challenging part was getting the right widgets to appear consistently in both Claude and ChatGPT. Some prompts initially selected the wrong tools, and I also faced a few issues with ChatGPT's screen interactions. I reviewed the tool descriptions, improved them, tested the prompts again and checked the results on the updated live server.

**What I want to learn next:** I want to explore how to make AI-powered applications more reliable across different platforms, improve their user experience and build practical products that solve real business problems.
