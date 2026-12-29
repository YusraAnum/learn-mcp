# The widget library

Five parts that every screen is built from. They hold no data and call no tool: a screen gets the data from its tool and hands it to the parts.

| Part | File | Use it for | Don't use it for |
| --- | --- | --- | --- |
| KPI card | `KpiCard.tsx` | One headline number, with its change from the period before | Comparing many items |
| Chart | `Chart.tsx` | A trend over months (columns), or a ranking of products or customers (bars) | Exact single records |
| Table | `DataTable.tsx` | Records to read one by one, or the numbers behind a chart | A trend |
| Form | `Form.tsx` | What the user must fill in, or say yes to, before something is saved | Showing data only |
| Report | `Report.tsx` | A job with steps or rows, how far it is, then its result | A quick question |

**The same props everywhere:** `title` (what it is), `note` (a short line under it), then the part's own data. Numbers arrive as numbers and are written by `format.ts`, so an amount looks the same on every screen.

**Theme:** all colours are variables in `widget.css`, taken from the chat's own light or dark theme. A part never names a colour.

**Text that people typed** (customer and product names, reasons from a file) is always passed as text, so React shows it and never runs it.

`Screen.tsx` is the frame around the parts: the heading, and the messages for loading, an error and nothing to show. `use-tool-app.ts` is the connection to the chat.
