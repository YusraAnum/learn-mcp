# Distribution: getting Stockroom into the directories (step 20)

Nothing has been submitted. This page says what each directory asks for, what is ready and what is missing. The rules were read on 29 December 2026: Claude's [submission page](https://claude.com/docs/connectors/building/submission) and [review criteria](https://claude.com/docs/connectors/building/review-criteria), and OpenAI's [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines) and [submission guide](https://developers.openai.com/plugins/deploy/submission).

## Checklist

| Asked for | Claude | ChatGPT | State |
| --- | --- | --- | --- |
| Remote server on https | yes | yes | Ready |
| OAuth sign-in, no fixed tokens | yes | yes | Ready |
| Title and correct hints on every tool | yes | yes, all three hints | Ready; a test checks each tool |
| Read and write in separate tools, names up to 64 characters | yes | yes | Ready |
| Descriptions that only say what a tool does | yes | yes | Read again before submitting |
| Errors that say what to do | yes | yes | Ready |
| No prices, upgrade offers or payment links | not asked | **yes, section 5.1** | Ready as a setting, see below |
| Tried every tool as a custom connector | yes | yes | A full pass is needed right before submitting |
| Privacy policy on a public page | asked for in the form | yes | Draft below, not published |
| Terms of service on a public page | not asked | yes | Draft below, not published |
| Public documentation | yes | not asked | Missing |
| Support contact | yes | yes | Missing: a real address |
| Icon | yes | icon and logo, light and dark | Missing |
| Screenshots of the screens | 3 to 5 PNG, 1,000 px or wider, without the prompt | in the listing | Missing at that size |
| Test account for reviewers | if they ask | yes, without codes or email links | Planned below |
| Test cases | not asked | five that work, some that don't, and a video | Planned below |
| Verified developer, and proof that the domain is ours | not asked | yes | Missing |
| A paid Claude plan to submit | yes | not asked | Check before submitting |
| Own domain that matches the product | expected | proof needed | Missing: it runs on `workers.dev` |

**A rule to check first.** Claude's directory doesn't accept a connector that transfers money. Ours moves none: Stripe takes the payment on its own page, for our own product. If a reviewer sees that differently, set `planLinks` to `"off"` there too.

## Two settings, one server

`planLinks` in `environments.ts` becomes `PLAN_LINKS` in the Worker.

| | `"on"` (custom connector) | `"off"` (ChatGPT's directory) |
| --- | --- | --- |
| Limits | the same | the same |
| `change_plan` | offered | not offered |
| `get_my_plan` | with plans and prices | only this company's plan and use |
| "Limit reached" | with how to upgrade | what happened and when the count starts again |

OpenAI does allow a link to a page that only informs about plans. We leave it out, because a link that can't be misread is no link. The listed version would be a second Worker with its own address and the same databases. It isn't deployed. Only `"on"` shows links, so a typing mistake hides them.

## Test account for reviewers

- One company, `Stockroom Review`, with the made-up sales the seed script writes. No real customer's data.
- One admin with a password, and no code by email or phone. A second person with the role `member`, to see a refusal.
- On the Team plan in Stripe's test mode, so a reviewer doesn't run out of calls.
- The password goes into the directory's private form only, never into this repo.
- Kept for later reviews, and tried again before each one.

| # | Prompt | Tool | Result |
| --- | --- | --- | --- |
| 1 | "Show me our sales for the last three months" | `show_sales_dashboard` | A dashboard with figures and a trend |
| 2 | "List the latest five orders" | `list_orders` | A table of five orders |
| 3 | "What is our return policy for opened bags?" | `search_sales_policy` | An answer that names the document and line |
| 4 | "Create an order for the first customer: 2 Espresso Blend 1kg" | `create_order` | It asks first, then gives an order number |
| 5 | "What plan are we on?" | `get_my_plan` | The plan and the calls used |
| 6 | As the member: "Remove the other user" | `remove_member` | Refused: it needs an admin |
| 7 | "What did other companies sell?" | none, or own data only | Nothing about another company |

## Screenshots

Of the answer only, without the prompt: the dashboard, the orders table, the order form, the forecast, and (for Claude only) "My plan". All with the review company's made-up data.

## Privacy policy (draft)

> A draft for a lawyer to read, not legal advice. The parts in [brackets] are open.

**Who we are.** Stockroom, [legal name and address]. Questions: [support address].

**What we keep.** Your name, email address and a protected form of your password. Your company's name, members and roles. What your company puts in: customers' names and email addresses, orders, products, policies, settings, drafts and reports. The number of calls each month. A record of which tool was used, by whom and when, without what was typed. Your plan and Stripe's numbers for your customer and subscription.

**What we don't keep.** Card details: Stripe takes them on its own page. Your chat: we get only what the assistant puts into a tool call.

**Why.** To answer your questions, keep companies apart, find faults and misuse, and charge for the plan. We don't sell data, show advertising or train models with it.

**Who else gets it.** Cloudflare (runs the server, sign-in and search), Neon (the database) and Stripe (payment). The chat app you connect gets the answers to your questions, under its own policy. An address that you subscribe to events gets those events.

**How long.** Business data stays until your company asks us to delete it. Drafts stop working after 24 hours. Technical logs are kept for a few days. [How long after closing an account? How long must invoices be kept?]

**Your choices.** Disconnect the app at any time. An admin can remove members and see the record of actions. Write to us to get, correct or delete data. [Rights under your country's law.]

## Terms of service (draft)

> The same: a draft for a lawyer.

1. **The service** answers questions about your company's sales and records orders, through a chat app you choose.
2. **Your account.** You are responsible for who you invite. Admins can change settings, people and the plan.
3. **Your data** is yours. You allow us to use it only to run the service.
4. **Check before you act.** An assistant can misunderstand. Forecasts are estimates.
5. **Plans.** Prices and limits are on the plans page. A paid plan renews every month until you cancel, and then runs to the end of the time that is paid for. [Refunds. Tax.]
6. **Fair use.** Don't try to reach another company's data, get round a limit, or overload the service.
7. **Ending.** You can stop at any time. We can close an account that breaks these terms. [Notice.]
8. **[Liability, governing law, changes to these terms.]**

## What is missing before I could submit

1. A business that may sell this, in the country where it really is, with a bank account Stripe accepts there. The Stripe account is for tests.
2. An own domain, a support address, and public pages for the documentation, the privacy policy and the terms, read by a lawyer.
3. Icons, and screenshots at the size asked for.
4. A way for a user to verify an email address and to reset a password. Today the server sends no email.
5. A way to delete a company's data completely. `TENANCY.md` lists the steps, but no script does them.
6. For ChatGPT: a verified developer, the second Worker with `planLinks: "off"`, the test cases on video.
7. A full manual pass of every tool with the review account.
