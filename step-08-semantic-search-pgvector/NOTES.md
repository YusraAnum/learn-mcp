# Step 08 notes: Search by Meaning with pgvector

Live server: https://learn-mcp-step-08.yusra-mcp-2026.workers.dev/mcp (deployed 2026-12-25)
Route: On my own
Hours: in class 0 · at home 4.5 · total 4.5 (from the timestamps of the build chat, breaks over 30 minutes left out)
Project defence video: TO DO (Yusra)

## Setup

Copied from step 7 on 2026-12-25 (73 source files), then renamed to `learn-mcp-step-08`.

| Resource | Value |
| --- | --- |
| Sign-in database (D1) `learn-mcp-step-08-auth` | `a8a3183e-48bb-44e3-9a97-15931989cae0`, both auth migrations applied; its test users are under Live test data |
| Settings cache (KV) `learn-mcp-step-08-settings` | `524f7d06e8534cd5a0b26cbe3bd25e5a` |
| Neon `stockroom-enterprise` | `step-08` (`br-silent-moon-bnrgj1pf`) and `step-08-dev` (`br-tiny-cake-bndvq7yc`), both from `production`, step 7's enterprise database |
| Neon `learn-mcp` | `step-08` (`br-green-waterfall-bom8s7tf`) and `step-08-dev` (`br-mute-cell-bo0z5ws7`), both from `step-07`, auto-delete off. The project now has 9 of its 10 branches |
| Hyperdrive `learn-mcp-step-08` | `1edee5648d3b4e9394ec1f12d06376a2`, to `learn-mcp` / `step-08`, as `stockroom_connector`, caching off |
| Hyperdrive `learn-mcp-step-08-enterprise` | `1466e9aea9914c3bb80ede295a1f855c`, to `stockroom-enterprise` / `step-08`, as `stockroom_connector`, caching off |

Before any step 8 code: 203 of 203 tests passed, and the typecheck and build had no errors.

- `compatibilityDate` stays at `2026-12-17`. With 2026-12-25 the tests don't start: the installed local runtime supports nothing newer than 2026-12-17.
- The test database now uses port 15408. Windows had reserved the old range (54331 in step 7, then 54332).
- The older migration files are unchanged, because their checksums are recorded in the databases.

## Migration 0008: policies and embeddings

- Adds pgvector, `policy_documents`, `policy_passages` and a description with an embedding column on `products`. The company is in every key, and row-level security is enabled and forced.
- The connector can't update a passage. A document is replaced as a whole, so a rule never keeps an old embedding.
- All 213 tests pass (10 new). They run on Postgres 17 with pgvector 0.8.7; the Neon branches run Postgres 18.7 with pgvector 0.8.7.
- Applied on 2026-12-25 to both `step-08-dev` branches: every product has a description (64 shared, 32 enterprise) and the role check finds no problems. Applied the same day to the two live `step-08` branches: orders, order items, customers and prices are the same before and after.
- One exception, explained in the file: `FORCE` is lifted for the owner during one `UPDATE`, to describe the sample products of every company, and put back in the same transaction.

## Embedding the policies

- `policies/alice-shared/` and `policies/bob-enterprise/` hold three policies each: discounts, returns and credit terms. A first-time customer gets up to 15% at Alice's company and 10% at Bob's.
- One passage per rule. A citation's line is the line in the file, counting the title and the blank line, so rule 1 is on line 3.
- `src/search/embedder.ts` refuses any answer that isn't exactly 1,024 numbers for each text. The model's name is stored beside every embedding.
- The question and the passages must use the same model: each model places meanings in its own way, so numbers from two models can't be compared.
- `npm run embed -- <organization ID> <folder>` finds the company's database from the `tenants` table, calls the model, then saves everything in one transaction. Its Workers AI token lives in the git-ignored `.env.ai`.
- Unit tests and CI use a test embedder: no network, no account. It shows the wiring is right, not how good the real model is.
- First run with the real model, 2026-12-25: 14 rules and 16 products loaded for each company on the two `step-08-dev` branches. The live companies were loaded the same day (see Live test data).

## The three search tools

| Tool | Who | What it does |
| --- | --- | --- |
| `search_sales_policy` | every member | up to three of the company's rules, each with document, line and similarity, or `abstained: true` |
| `find_products` | every member | up to five products by what they are for, or by the words and size in their name, or `abstained: true` |
| `add_policy_document` | admins | adds a policy, or replaces its last version, in one transaction |

- The question is embedded before the transaction opens. The search then runs inside `forTenant()`, with the company from the token: no tool takes a company as input.
- Something is always nearest, so below a lowest similarity the tools abstain. The number belongs to the model (`src/search/threshold.ts`). bge-m3's is 0.55, measured below.
- If any of a company's rules were embedded with another model, the search refuses, because skipping them could hide the rule that answers.
- A document over 20,000 characters or 200 rules, or a rule over 1,000 characters, is refused and the old version stays.
- 273 of 273 tests pass, including the password tests below.
- **Isolation.** `test/search/tools.test.ts` asks each company for every rule of the other, word for word, and gets only its own rules back. It still holds with the `org_id` filter removed from the query, because row-level security is forced.

## Measuring retrieval

`evals/retrieval.json` has twelve questions, six per company: five the policies answer and one they don't. `npm run eval:retrieval` measures the real model.

| bge-m3, 2026-12-25 | Threshold 0.5 (start) | Threshold 0.55 (chosen) |
| --- | --- | --- |
| Found in the top three | 10/10 | **10/10** |
| Abstained correctly | 1/2 | **2/2** |

- **Why 0.55.** At 0.5, "Do we match a competitor's price?" got a discount rule back (0.535). The lowest right answer in the set scored 0.602. I then tried 39 other questions: at 0.55 all 19 answerable ones were found and 15 of 20 others abstained; at 0.56 one right rule was lost, and at 0.6 two.
- **What the threshold can't do.** Five of those 20 still got a rule back, such as "Do you have a minimum order size?" (0.603). Real and wrong answers overlap, so no number separates them all. That is why the tool returns the rule's text and tells the model to check that it answers the question. The 39 questions helped choose the number, so they don't prove it.
- **Search by words.** For three product-code questions, meaning alone found one: "Lids 12oz (100)" scored 0.525 and "Syrup 750ml" 0.457, both below the threshold. By words all three are found, so `find_products` now does both. `search_sales_policy` stays with meaning only: its set is already 10/10.
- **CI.** `.github/workflows/step-08.yml` runs the tests and the eval with the test embedder, and fails if either number drops below the baseline in the JSON file. The test embedder's word list was extended to cover these questions, so its 10/10 guards the code, not the model's quality. It passed on GitHub on 2026-12-26, on the first push ([run](https://github.com/YusraAnum/learn-mcp/actions/runs/51837480044)).

## The vector index and the cost

Migration 0009 adds an HNSW index on `policy_passages.embedding`. Applied on 2026-12-25 to both `step-08-dev` branches and both live `step-08` branches.

- **`EXPLAIN` today:** the index isn't used. With 14 rules Postgres reads them all, measures and sorts them in 0.17 ms, and the answer is exact. When I made it use the index, all twelve questions still passed.
- **When it matters.** In a throwaway local Postgres, one company with 6,000 random embeddings took 861 ms without the index and 2 ms with it. A company with 14 rules in the same table still didn't use it.
- **The trap: one index for every company.** The index offers its 40 nearest rows, and only then does the company filter apply. A small company beside a large one got 1 rule instead of 3. No other company's row leaked, but a real answer could go missing. `hnsw.iterative_scan` in `src/db.ts` keeps the search going until it has enough rows, and `test/search/vector-index.test.ts` fails without it.

| Per 1,000 passages | Estimate | From |
| --- | --- | --- |
| Storage | about 13 MB: 5 MB of rows, 8 MB of index | the 6,000-row measurement |
| Storage cost | $0 inside Neon's free 1 GB per project; about $0.005 a month at $0.35 per GB | [Neon pricing](https://neon.com/pricing) |
| Embedding once | about 32 Neurons, $0.0004 (assuming 30 tokens a rule) | [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/): 1,075 Neurons or $0.012 per million tokens |

Each question is embedded too, at well under one Neuron. The free allowance is 10,000 Neurons a day, so at this size the model costs nothing. Prices read on 2026-12-25.

## Live test data

Step 8 has its own sign-in database, so both test users signed up again on 2026-12-25. Each is the admin of their own company.

| | Alice Shared | Bob Enterprise |
| --- | --- | --- |
| Sign-in | `alice2.step08@example.com` | `bob.step08@example.com` |
| Company ID | `AiuHQDORvfOVPkzSogcVa6lHi4OSteOg` | `OT08xJj9IRIxQCXPCpCjMYmRfWB4D4bF` |
| Database | shared, `learn-mcp` / `step-08` | dedicated, `stockroom-enterprise` / `step-08` |
| Loaded | 452 orders, 16 embedded products, 14 rules | the same counts, his own 14 rules |

- `alice.step08@example.com` is an unused, empty account.
- The live `tenants` table still named step 7's Bob, copied with the branch, and a dedicated database takes one company. I removed that one row and placed the new Bob. His old orders stay, and step 7's own database wasn't touched.
- Orders and order items of every company that was there before are unchanged (compared by checksum).

## Error 1102 at sign-in, and the fix

On 2026-12-25 I couldn't connect Claude: the sign-in page said "Something went wrong", then Cloudflare showed error 1102, "Worker exceeded resource limits".

- **Cause.** Better Auth hashes passwords with scrypt, which is slow on purpose. The free plan gives a Worker 10 ms of CPU a request and tolerates going over only now and then. A password check with a made-up email failed 4 times out of 4 here. Step 7 runs the same code and passed 2 of 2, so it can hit this too.
- **Fix.** `src/auth/password-hasher.ts` runs the same hash in a Durable Object, which gets 30 seconds of CPU, on the free plan too. It stores nothing. The hash is no weaker, and passwords saved before still work. The other choice was Workers Paid, $5 a month.
- **Proof, from the live logs after the deploy.** Hashing takes 71 to 113 ms in the Durable Object, and the sign-in request itself 3 to 8 ms. Five of five checks answered 401 as they should; a sixth was stopped by the rate limit (429). Starting a connection took 5 to 8 ms, and 38 ms once, on a cold start.
- **Logs.** Workers Logs are now on, because without them the cause couldn't be seen. Bodies aren't recorded, token headers are redacted and query strings are dropped. A search of the logs found neither the test email nor the test password.

## Live tests

**Claude, as Alice** (2026-12-25, reads only, through the live connector, called from Claude's Code tab):

| Asked | Got | Result |
| --- | --- | --- |
| `whoami` | Alice's company ID, `admin` | PASS |
| First-time customer's discount | up to 15%, Discounts line 3, similarity 0.808 | PASS |
| "Do we match a competitor's price?" | `abstained: true`, no rule | PASS |
| Restocking fee, which only Bob's policy has | three of Alice's own return rules, nothing of Bob's | PASS for isolation. It didn't abstain: the rules are about returns but don't mention a fee |
| "something to stop drinks spilling" | Takeaway Lids 12oz (100) first, 0.679 | PASS |
| "syrup 750ml" | both syrups, matched by words | PASS |
| "a laptop charger" | `abstained: true` | PASS |

**A Claude chat, as Alice** (2026-12-25): the discount question was answered with up to 15%, citing Discounts line 3, plus line 5 for anything higher (`claude.png`). The price-match question got "your company's sales policies don't cover price matching" and no cited line (`claude2.png`). Both PASS.

**Bob, through the connector** (2026-12-25, reads only). `whoami` gave Bob's company, role admin.

| Question | Answer | Result |
| --- | --- | --- |
| First-time customer discount | at most 10%, Discounts line 3 (0.772); Alice's 15% did not appear | PASS |
| Do we match a competitor's price? | abstained | PASS |
| Restocking fee | 10% on every return, Returns line 6 (0.846); Alice's search never showed this rule | PASS |
| Something to stop drinks spilling | Takeaway Lids 12oz first (0.679) | PASS |

Switching user: the first attempts still gave Alice's 15%, correctly, because the connection was still Alice's. Connect opens in the default browser (Edge), where Alice was signed in, while Bob had signed in from another browser. Signing Bob in inside Edge fixed it.

**A Claude chat, as Bob** (2026-12-26): up to 10%, citing Discounts line 3, and it said the policies don't tell whether the line 4 volume discount can be added to it. The price-match question got "your company's policies don't cover this". Both PASS (`claude3.png`). The connector is named "Yusra-mcp-2026 MCP" in Claude, not "Stockroom Step 8", so Claude picked it by its tools.

**ChatGPT, as Bob** (2026-12-26): the sign-in database shows Bob allowed ChatGPT for Bob Enterprise's company at 2026-12-25 19:15 UTC. It answered at most 10%, citing Discounts line 3, and said the policies have no rule on matching a competitor's price. Both PASS (`chatgpt.png`).

## Practice

Practice: 1 A, 2 D, 3 B, 4 C, 5 B, 6 A, 7 D, 8 B, 9 C, 10 D, 11 D, 12 C, 13 C, 14 A, 15 A

## Reflection

- What I learned: I learned how semantic search uses embeddings and pgvector to find information based on meaning rather than exact keywords. I understood how cosine distance, similarity thresholds, citations, and abstention help produce accurate and trustworthy answers. I also learned the importance of using the same embedding model, maintaining tenant isolation through Row-Level Security, and evaluating retrieval with a fixed question set.
- What was hard, and how I got past it: Understanding embeddings, cosine distance, similarity thresholds, and the difference between search by meaning and search by words was challenging at first. I overcame these difficulties by reviewing the concepts, studying practical examples, and understanding how each component works together. I also learned why a system should abstain instead of providing an unsupported answer. What took the most time was signing in and connecting: Claude would not connect as Bob. Bob was signed in in one browser, but Connect opened Edge, where Alice was still signed in. Signing in as Bob in Edge fixed it.
- What I will learn next on my own: I will further explore pgvector, hybrid search, HNSW indexing, retrieval evaluation, and secure multi-tenant databases. I also want to improve my understanding of how AI systems retrieve reliable information, cite original sources, and avoid hallucinations in real-world applications.
