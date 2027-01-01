# Lesson progress

- Finished: step 20, tagged `step-20-done` and pushed. Step 21, prompt 1: step 20's code copied, renamed, all checks pass
- Finished: step 21, prompt 3: the clean base of `moiz-stockroom-inventory` (the Worker stays `learn-mcp-step-21`, Cloudflare account `learn-mcp-4`), with its own D1, Neon project and Hyperdrive config
- Finished: step 21, prompt 4: migrations 0004 and 0005 (six tables) on Neon, 17 stock tools, two sample shops, 250 tests pass. Committed, not deployed
- Started: step 21, prompt 5: the stock screen and the reorder form are built (2 of 4). Migration 0006 is not on Neon yet: apply it (`npm run db:migrate:all:prod`, ask first) before the next deploy
- The shop: a kiryana (grocery) store that tracks stock in a paper register. Check in the interview: cartons and pieces, loose goods by weight, expiry dates
- Interview: Q1 to Q18 are in step 21 `CLIENT.md`. The learner will ask Moiz the 7 follow-ups under "Still to ask" (a price in rupees comes after the demo), and add the date and length
- Decided: see "Design decisions" in step 21 `NOTES.md` (stock as dated entries, six kinds, daily sales by voice with a confirmation, reorder level with safety stock, `entered_by` from the token, repeated sales are asked about, staff and manager permissions, `org_id` with RLS) with decision 11: negative stock is allowed, with a warning and a later count, and decision 12: orders can arrive in parts, and the manager can cancel the rest, and decision 13: the stock screen sorts by urgency, and decision 14: the reorder form suggests a quantity, and decision 15: with the delivery time and the safety stock
- Extras decided: alerts (Events) and waiting for the supplier (Workflows). The order draft was dropped
- Decided: follow the bootcamp closely, Web Push only after the demo. The learner agreed to the full design in `NOTES.md`
- Next: the learner commits, then the order card and the dashboard. The connected `stockroom-inventory` server is someone else's: don't use it or look at it
- Events and the Workflow return from step 20 with prompt 6
- Check again: the limit is checked by the server, not by ChatGPT or Claude; a "call" is a tool call, not a phone call
- Still to do by the learner: tags `step-04-done` and `step-08-done` are missing (the work is there); defence videos for steps 4, 8, 10, 15 and 18; the submission form
