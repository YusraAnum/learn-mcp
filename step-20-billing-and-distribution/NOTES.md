# Step 20 notes: Billing and distribution

Live server: https://learn-mcp-step-20.learn-mcp-4.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 2.9 · total 2.9 (from the timestamps of the build chat)

The design is in `plan.md`, the directory checklist in `DISTRIBUTION.md`, and what the server keeps apart for each company in `TENANCY.md`.

## Setup

Copied from step 19 on 2026-12-29, with a Worker, D1, KV, queues, Hyperdrive configs (caching off), Workflow and secrets of its own in the Cloudflare account `learn-mcp-4`, and its own branch in each of the two Neon projects. Stripe runs in a sandbox only. The server has its own Stripe key, with rights to open a payment page and Stripe's plan page and to read a subscription. It is refused for customers and refunds. The live version is 1.2.0 (`82c22b9b`).

## What I decided, and why

| Plan | Price a month | Calls a month |
| --- | --- | --- |
| Free | $0 | 100 |
| Pro | $29 | 2,000 |
| Team | $99 | 10,000 |

- **The whole company shares one plan and one count.** The count starts again every month.
- **A sales report of a year or more counts as 25 calls**, and the server asks first. Any other call counts as 1. Looking at the plan, upgrading and following a report are free, so a company at its limit can always see why and go on.
- **Only an admin can change the plan.** The card number is typed on Stripe's own page, never in the chat.
- **The plan changes only when Stripe says so**, in a signed message. Coming back from the payment page changes nothing.

## Results

- All 653 tests pass. In one full run five tests timed out because the computer was very slow (30 minutes instead of 4). They passed when run again, and so did the whole first half.
- Stripe refused my payment page at first: it had renamed the "card only" setting. The stand-in for Stripe in the tests didn't know that. A check against the real sandbox found it before the first deploy, and the stand-in now refuses the old name too.
- In Claude, as Alice: the fourth yearly report was refused on the Free plan (25 calls needed, 7 left, nothing used), the upgrade to Pro went through Stripe's page with a test card, and `get_my_plan` then showed 93 of 2,000. All five new or changed tools were chosen correctly.
- In ChatGPT, as Bob: his company was still on Free with 0 calls used after Alice had upgraded hers. ChatGPT asked before every yearly report. The fourth one was refused (25 needed, 23 left), and after his own test upgrade the plan showed 77 of 2,000. All prompts are in `evals/manual-pass.md`.
- The figures in the reports match each other and the live database: 105 orders and 7,022.90 USD for July to September 2026.

## What is not perfect

- A report of more than a year asks twice: first about its cost, then about its size.
- A user can sign up again with another email and get a new company with 100 more free calls. The new company is empty, so a real customer gains little, but nothing stops it. Checking the email address would make it harder.
- An app that can't show a form gets the question as text, and the server then trusts the model to ask the user.
- When the user answers on the report's screen, the model may not notice. Claude once said that a report hadn't been built when it had.
- Two messages from Stripe with the same second are applied in the order they arrive.
- On the live server both test companies are in the shared database. The dedicated database is covered by the automated tests only, in this step.
- The new architecture rule and the billing code went into one commit. They should have been two, so that the rule is seen on its own.
- The eval script with an API key hasn't been run. The prompts were tried by hand.

## Screenshots

Claude: `claude-limit-reached.png` (Free plan, a report refused) and `claude.png` (the Pro plan after the test upgrade). ChatGPT: `chatgpt-asks-first.png` (the question about 25 calls), `chatgpt-limit-reached.png` and `chatgpt.png`.

Practice: 1 A, 2 D, 3 D, 4 B, 5 D, 6 B, 7 D, 8 A, 9 B, 10 A, 11 A, 12 C, 13 D, 14 B, 15 C

## Reflection

**What I learned:** I learned that building features is not enough for an app: its billing, subscription plans and usage limits must be managed too. I learned that the payment goes through Stripe, and the plan is upgraded only after the payment is confirmed. I also understood that all the members of a company can share one plan and one usage limit.

**What was hard, and how I got past it:** The hard part was understanding the Stripe payment flow and the testing in ChatGPT. In some places I didn't get the result I expected, and I had to check again. I looked carefully at the screenshots and the test results, and tried to understand what was really happening in the backend. This showed me how important debugging and testing are.

**What I want to learn next:** I want to build a billing and subscription system by myself. I also want to learn how the data and usage limits of different companies are managed securely, so that in future I can build a complete application independently.
