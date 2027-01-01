# Lesson progress

- Finished: step 20, tagged `step-20-done` and pushed. Step 21, prompt 1: step 20's code copied, renamed, all checks pass
- Finished: step 21, prompt 3: the clean base of `moiz-stockroom-inventory` (the Worker stays `learn-mcp-step-21`, Cloudflare account `learn-mcp-4`), 184 tests pass, with its own D1, Neon project and Hyperdrive config. Not deployed
- The shop: a kiryana (grocery) store that tracks stock in a paper register. Check in the interview: cartons and pieces, loose goods by weight, expiry dates
- Interview: Q1 to Q18 are in step 21 `CLIENT.md`. The learner will ask Moiz the 7 follow-ups under "Still to ask" (a price in rupees comes after the demo), and add the date and length
- Decided: see "Design decisions" in step 21 `NOTES.md` (stock as dated entries, six kinds, daily sales by voice with a confirmation, reorder level with safety stock, `entered_by` from the token, repeated sales are asked about, staff and manager permissions, `org_id` with RLS) and six draft tables, with `stock_requests` for approvals, and draft tools and screens
- Extras decided: alerts (Events) and waiting for the supplier (Workflows). The order draft was dropped
- Decided: follow the bootcamp closely, Web Push only after the demo. The learner agreed to the full design in `NOTES.md`
- Next: prompt 4, tables and core tools. First question: what should the database refuse, such as a sale bigger than the stock? The connected `stockroom-inventory` server is someone else's: don't use it or look at it
- Events and the Workflow return from step 20 with prompt 6
- Check again: the limit is checked by the server, not by ChatGPT or Claude; a "call" is a tool call, not a phone call
- Still to do by the learner: tags `step-04-done` and `step-08-done` are missing (the work is there); defence videos for steps 4, 8, 10, 15 and 18; the submission form
