# Widgets in a real browser

2026-12-27T20:18Z, https://learn-mcp-step-18-staging.learn-mcp-3-a02.workers.dev, Chrome driven by Playwright. **12 of 12 pass.**

| Check | User | Tool | What the widget showed | Console errors | Result |
| --- | --- | --- | --- | --- | --- |
| case-1 | alice | `get_sales_summary` | 955.15 | none | pass |
| case-2 | alice | `get_sales_summary` | 129.15 | none | pass |
| case-3 | alice | `get_sales_summary` | Espresso Blend 1kg 160 | none | pass |
| case-4 | alice | `get_sales_summary` | Al-Noor Bakery 167 | none | pass |
| case-5 | alice | `list_orders` | 1 of 1 matching orders | none | pass |
| case-6 | alice | `list_orders` | 2 of 2 matching orders | none | pass |
| case-7 | alice | `list_orders` | No orders match. | none | pass |
| case-8 | alice | `list_orders` | 2 of 2 matching orders | none | pass |
| case-9 | bob | `get_sales_summary` | 474.90 · all sales in this range · 7 orders · 72 units | none | pass |
| next-page | alice | `list_orders` | page 1: SO-2026-0452, SO-2026-0451, SO-2026-0450, SO-2026-0449, SO-2026-0448; page 2: SO-2026-0447, SO-2026-0446, SO-2026-0445, SO-2026-0444, SO-2026-0443 | none | pass |
| dark-theme | bob | `get_sales_summary` | 12 months, heading colour rgb(236, 236, 236) | none | pass |
| order-form | alice | `open_order_form` | form open, customer orders@greenleafcafe.example, nothing saved | none | pass |
