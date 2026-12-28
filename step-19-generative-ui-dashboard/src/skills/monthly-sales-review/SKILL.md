---
name: monthly-sales-review
description: Prepare a monthly sales review from the company's own data, with a sales dashboard, a comparison with the month before and with target, and a short summary with recommendations. Use when the user asks for a monthly review, a month-end report, "how did we do last month", or what to do about last month's sales.
metadata:
  version: "2.0.0"
---

# Monthly sales review

A review one person can read in two minutes: what happened, why, and what to do next.

## 1. Choose the month

Use the month the user names. If they name none, use the last complete month and say which one you chose. If the month isn't over yet, call it "so far" and don't compare it with a full month as if both were finished.

## 2. Get the company's own rules

- Call `get_company_settings` for the currency and the order total that counts as large.
- If this server also offers a `company-playbook` skill, load it for the sales target, product terms and sign-off steps. If it doesn't, leave the target out of the review. Never guess one.

## 3. Pull the numbers

Each call below puts a screen in front of the user, so make these two and no more:

1. `show_sales_dashboard` for the review month, from its first day to its last, with `sections: ["kpis", "products", "customers"]`. This is the main screen: the figures, the change from the month before, the target, and what drove it.
2. `get_sales_summary` with `groupBy: month`, from five months before the review month to its last day. This is the trend: a dashboard of one month can't show one.

Then use `list_orders` once, only if the numbers raise a question that single orders can answer, such as one customer behind a jump. Filter it by that customer or product and by the month's dates. Never page through orders to add them up: the dashboard already holds the totals.

## 4. Check before you recommend

If a recommendation involves a discount, a return or credit, call `search_sales_policy` first and cite the document title and line. If the policies don't cover it, say so.

## 5. Write the review

Don't repeat the screens as text. Write, in this order:

- **Headline:** one sentence with the month's revenue in the company's currency, and the change from the month before as an amount and a percentage.
- **Against target:** only if there is one, in the playbook or on the dashboard: above or below, and by how much.
- **What drove it:** two or three points, each naming a product or customer and its figure.
- **Watch:** one risk the numbers show, such as one customer making up a large share of revenue.
- **Next month:** two or three recommendations. Each says what to do, and which number above is the reason. If the playbook has a sign-off step for it, say who must approve.

## Rules

- Use only figures the tools returned. Work out differences and percentages from them, and check the arithmetic.
- Separate what the data shows from what you think is the reason. The data has no causes in it.
- If the month has no orders, say so and stop.
- A review only reads. Don't create an order or change a setting as part of it.
