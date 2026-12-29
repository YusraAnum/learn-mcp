# Plan: what Stockroom sells, and how the server checks it (step 20)

I approved the three plans before any billing code was written. Money is Stripe's test mode only.

## The plans

| | Free | Pro | Team |
| --- | --- | --- | --- |
| Price a month | $0 | $29 | $99 |
| Calls a month, for the whole company | 100 | 2,000 | 10,000 |

- One tool call counts as 1. A sales report of a year or more counts as 25, and the server asks first.
- Only calls that worked count. A refused call, a mistake or a question counts as 0.
- `get_my_plan` and `change_plan` are free, so a company that has used everything can still see why and upgrade.
- `get_import_status` and `get_report_status` are free too: a screen repeats them by itself while it waits for work that was already counted.
- The count starts again on the first of each month (UTC). Only the company's admin can change the plan.

## Do the prices cover the costs?

Prices read on 29 December 2026: [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Neon](https://neon.com/docs/introduction/plans), [Stripe](https://stripe.com/pricing) (US cards). This is an estimate, not a bill.

| Cost a month | Amount | Why |
| --- | --- | --- |
| Cloudflare, paid plan | $5.00 | Includes 10 million requests. A Team company's 10,000 calls are a thousandth of that |
| Neon, shared database, never asleep | about $19.35 | 0.25 CU × 730 hours × $0.106. The worst case at the smallest size |
| Neon storage | $0.35 for each GB | |
| Stripe, for each Pro customer | about $1.35 | 2.9% + $0.30, and 0.7% for subscriptions |
| Stripe, for each Team customer | about $3.86 | The same |

- The fixed costs are about $25 a month. **One Pro customer covers them** ($29.00 − $1.35 = $27.65).
- The most a Free company can cost is about $0.22 a month: 100 calls that each wake Neon for five minutes. Usually many companies share the same five minutes.
- **A company with its own database costs up to about $19 more.** Team at $99 covers that; Pro doesn't leave enough, so the enterprise database should only come with Team or a contract. The server doesn't enforce that.
- Not counted: my time, support, tax, the model (the customer's own Claude or ChatGPT pays for it), and Workers AI for searches.

Today everything runs on free plans, so it costs $0.

## Where the check is

1. The token says who is calling, and the membership is checked, as before.
2. The plan is read from Neon in the same query as the company's database. No cache: an upgrade or a cancellation counts from the next call.
3. `CompanyUsage`, one Durable Object for each company, adds the call only if it still fits. It works through calls one at a time, so twenty at once can't pass the limit.
4. The tool runs. If it fails, the call is given back.

Work that runs later (reports, imports) remembers the plan it was started on. Before each step it reads the plan again, and stops if the company has a lower one now.

## How payment happens

1. An admin asks for a plan. `change_plan` makes a Checkout page at Stripe and saves its session ID with the company in Neon.
2. The chat app opens the page (URL-mode elicitation), or the user gets the link. No card detail comes near the chat or this server.
3. Stripe sends a signed message. The server checks the signature, finds the company from the saved session ID, never from the message's metadata, and changes the plan.
4. Each message counts once, and one that is older than the last change is ignored.

A company that already pays goes to Stripe's own page for its subscription, so it can't end up with two.
