# Oracle comparison

2026-12-27T22:32Z, https://learn-mcp-step-18-staging.learn-mcp-3-a02.workers.dev. **11 of 11 match.**

| # | User | Question | Oracle | Server | Result |
| --- | --- | --- | --- | --- | --- |
| 1 | alice | Money total: revenue from 10 to 20 March 2026 | 955.15 | 955.15 | match |
| 2 | alice | Money total: revenue on 15 May 2026 | 129.15 | 129.15 | match |
| 3 | alice | Top product by revenue, 1 to 7 June 2026 | Espresso Blend 1kg | Espresso Blend 1kg | match |
| 4 | alice | Top customer by revenue, 1 to 7 June 2026 | Al-Noor Bakery | Al-Noor Bakery | match |
| 5 | alice | Date edge: orders from 28 February to 1 March 2026, both days included | 1 | 1 | match |
| 6 | alice | Date edge: orders on the last day of the year | 2 | 2 | match |
| 7 | alice | Empty result: orders in December 2025 | 0 | 0 | match |
| 8 | alice | Orders with Green Tea in April 2026 | 2 | 2 | match |
| 9 | bob | Units sold from 10 to 14 August 2026 | 72 | 72 | match |
| 10 | bob | Cross-tenant: the rule on a new customer's first purchase. It must be Bob's, not Alice's | New customers may receive no more than 10% off their first purchase. | New customers may receive no more than 10% off their first purchase. | match |
| 11 | alice | Cross-tenant: the same question. It must be Alice's rule | A first-time customer may get a discount of up to 15% on their first order. | A first-time customer may get a discount of up to 15% on their first order. | match |
