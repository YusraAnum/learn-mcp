# Verification: moiz-stockroom-inventory

> Draft, 2 January 2027. It follows commit `3c6c05b`, which is on staging and not on the live app. It is finished for the commit that gets the tag `step-21-done`.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Typecheck, build, architecture check | Pass | [Pipeline run](https://github.com/YusraAnum/learn-mcp/actions/runs/53243544118) |
| 2. Automated tests | 326 tests in the Workers runtime with a real Postgres, with the cross-shop and confirmation tests | Pass | The same run |
| 2. Deployed server | Smoke check on staging: its own address, no entry without a sign-in, a made-up token refused | Pass | `npm run smoke -- staging` |
| 3. Running app | The 25 prompts of `EVALUATION.md` in Claude (web), as a helper and as a manager | 25 of 25 pass. Prompt 4 failed first, and passed after the repair. 15 ran on commit `7f95ae2`, the rest on `3c6c05b` | `EVALUATION.md` |
| 3. Running app | The same in ChatGPT | Not run yet | |
| 3. Running app | Signed in on staging as two shops: neither sees the other | Not run yet | `npm run tenants` |
| 4. Business answers | The app's answers compared with answers that Yusra worked out without the app's code | Not run yet | `verification/oracle.md`, to be written by Yusra |

## What failed, and what changed

- **A second order for the same goods was written without a question** (prompt 4). Only the tool's description asked the AI to check, so it depended on the AI. Now the server checks and asks. Run again on staging: it asked, and saved only after the answer.
- **The invitation's form was cancelled after 0.6 seconds**, and nobody had seen it. Nothing was saved, and the second try worked. The cause isn't known.
- **ChatGPT had no tools**, though it was signed in and had read the list. The likely cause is a pattern that only JavaScript can read. It is out of the list now, and a test checks that. To be confirmed in ChatGPT.
- **The stock table doesn't say that an order is late**, only that it is on the way. Open.

## What this does not prove

- That it works with a real shop's amounts: every shop here is made up.
- That an AI app always chooses the right tool. The same sentence can go another way next time, so the rules that matter are kept by the server.
- That it works on Moiz's own phone. Not tried yet.
- That a late delivery's alert comes by itself on the live app: a test shows it, the live result is still to be looked at.
