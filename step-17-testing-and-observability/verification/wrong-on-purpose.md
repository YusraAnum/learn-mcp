# A case that must fail

Every case in `oracle.md` matched on the first run, so this one shows that the comparison can catch a wrong answer. It is my own first count for case 8: I had typed "Green Tea" over another product in the sheet by mistake and counted 3 orders. Run it with `npm run oracle -- wrong-on-purpose.md`: it must report a mismatch.

| # | User | Question | Call | Look at | Oracle answer | How I got it |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Alice | Orders with Green Tea in April 2026 | `list_orders {"product":"Green Tea","from":"2026-04-01","to":"2026-04-30"}` | `totalMatching` | 3 | Wrong on purpose: counted with one line typed over |
