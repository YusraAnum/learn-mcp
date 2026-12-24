# Step 06 notes: Production Data Tools on Neon

Live server: https://learn-mcp-step-06.yusra-mcp-2026.workers.dev/mcp
Route: On my own
Hours: in class 0. at home 4. total 4

## What I built and how to run it

The step 5 sales server, made ready for paying clients:

- **Hyperdrive** pools connections to Neon. The Worker has no connection string, only the `HYPERDRIVE` binding, and it connects as a least-privilege role, `stockroom_connector`.
- **Two Neon branches.** `step-06` is production and sits behind Hyperdrive. `dev` was branched from it and is used by `npm run dev`.
- **Three new tools:**
  - `list_orders`: filters (dates, customer, product), cursor pagination, 20 orders per page by default and 50 at most.
  - `get_sales_summary`: totals by month, product or customer.
  - `create_order`: strict validation, with the order and its lines saved in one transaction and prices copied from the catalog.
- **Row-level security** is forced on all five business tables. Every tool reaches the database only through `forTenant()`, which sets the company for one transaction.

```powershell
npm test                              # needs Docker Desktop running (144 tests)
npm run db:migrate:status             # dev branch (.env)
npm run db:migrate                    # apply new migrations to dev
npm run db:roles                      # role check on dev; db:roles:prod for step-06
npm run db:setup-hyperdrive           # connector passwords + Hyperdrive config (prints only the ID)
npm run dev                           # local server on the dev branch, as stockroom_connector
```

## Branches, roles and Hyperdrive

| Branch | Job | Who connects |
| --- | --- | --- |
| `step-06` (from `step-05`) | production, behind Hyperdrive `e54f5ad3423040219ac9941abfa74e60` (caching disabled) | the Worker as `stockroom_connector` through Hyperdrive; migrations as `neondb_owner` |
| `dev` (from `step-06`) | local development and trying migrations first | `cf dev` as `stockroom_connector` (local string in `.env`) |

| Role | Made by | Can | Can't |
| --- | --- | --- | --- |
| `neondb_owner` | Neon | run migrations and seeds | TRUNCATE business tables (revoked in 0005). It has BYPASSRLS on Neon, so the Worker never uses it |
| `stockroom_connector` | migration `0005_connector_role.sql`, in SQL | SELECT business tables, INSERT orders and order_items, SELECT the shared sample sheet | UPDATE, DELETE, TRUNCATE, CREATE; it has NOBYPASSRLS and isn't in `neon_superuser` |

- **Why the role is made in SQL:** a role made in the Neon console joins `neon_superuser` and gets BYPASSRLS, which skips every policy. `test/roles.test.ts` reads `rolbypassrls` and fails if it is true.
- **What pooling changes:** without Hyperdrive, every tool call opened a new TCP + TLS connection to Neon and logged in. Hyperdrive keeps warm connections near the database and lends one out per transaction, so calls are faster and Neon's connection limit isn't used up. Hyperdrive points at Neon's **direct** host, not `-pooler`, because Hyperdrive does the pooling itself.
- **Why query caching is off (lesson 19.9):** a cache keys a result on the SQL text and its parameters. It never sees `set_config('app.tenant_id', ...)`, so two companies sending the same query could be served each other's rows. Every query also keeps `org_id = $1`, so no two companies' queries are ever identical.
- **Secrets:** the connector passwords were set by `npm run db:setup-hyperdrive`, which never prints them. The dev one is only in my git-ignored `.env`, and the step-06 one is only inside the Hyperdrive config.

## My decisions

- `forTenant(ctx, fn)` in `src/db.ts` is the only way into the database. It runs `BEGIN [READ ONLY]`, then `set_config('app.tenant_id', $1, true)` with the company from the verified token, then the queries, then `COMMIT`. The `true` means the company disappears at COMMIT, so a pooled connection never carries it to the next request.
- Read tools run `READ ONLY` transactions. Only `create_order` opens a write transaction.
- Timeouts (lesson 19.17): 5 s to connect and 3 s per statement. A sleeping database gets a clear "try again in a few seconds" error.
- `list_orders` uses keyset pagination on (order date, order id), not OFFSET. The cursor also remembers the filters, so a cursor reused with other filters is refused instead of skipping or repeating orders.
- `create_order` takes the customer's email and exact product names, never IDs, prices or a company. `unit_price` is copied from `products.list_price` inside the INSERT, as designed in step 5. Order numbers come from a per-company advisory lock inside the transaction.
- Logs carry only the tool name, the error name and the SQLSTATE code. They never carry the message, because Postgres puts row values in messages and details.
- `compatibilityDate` is `2026-12-17`: the newest published Workers runtime didn't support a later date, so today's date broke local dev and tests.

## Row-level security and the gaps it doesn't cover (lessons 19.8 to 19.10)

- `0006_row_level_security.sql`: ENABLE and FORCE on all five business tables. Each table has one policy, `FOR ALL`, with no `TO` clause so it applies to every role: `USING (org_id = current_setting('app.tenant_id', true))` and the same `WITH CHECK`. With no company set, `current_setting` returns NULL or '', so a query sees no rows and writes none.
- On the real dev branch, `stockroom_connector` saw 904 orders before 0006, 0 after it with no company set, 452 with `demo` set, and 0 again after COMMIT.
- Seed and migrations set the company the same way (`scripts/seed-my-company.ts` switches between `demo` and my company inside one transaction).

| Gap (lesson 19.10) | How it's closed here | Checked by |
| --- | --- | --- |
| "Not found" differs for another company's row | `create_order` gives the identical message for a missing customer or product and for another company's | data matrix |
| SECURITY DEFINER functions | none exist; the role check fails if the connector can call one | role check |
| Views that aren't `security_invoker`, materialized views | none; the role check fails if the connector can read one | role check |
| TRUNCATE ignores RLS | revoked from everyone, including the owner | role check |
| Roles that skip RLS | the connector has NOBYPASSRLS and no superuser; the owner (BYPASSRLS on Neon) never serves requests | role check, `db.test.ts` (`current_user` is the connector) |
| Rows in logs and errors | logs carry name and code only; errors carry no SQL or rows | data matrix (log spy) |
| Cache that ignores the company | Hyperdrive caching disabled | `npx cf hyperdrive get` |

## Which check catches which bug (lesson 19.12)

Three bugs were planted one at a time, the full suite (144 tests) run, and each bug removed again.

| Planted bug | Data matrix | Role check | Query check | Static check | Result |
| --- | --- | --- | --- | --- | --- |
| 1. The `orders` policy with `WITH CHECK (true)` | **caught** (4 tests: inserts for Bob and with no company succeeded) | **caught** (policy has `WITH CHECK true`) | passed | passed | 5 failed |
| 2. `list_orders` running outside `forTenant` (a new `withoutTenant()` in `db.ts`) | **caught** (positive control: Alice saw none of her own orders) | passed | passed | **caught** (`db.ts` exports something besides `forTenant`) | 12 failed |
| 3. `list_orders` with no `org_id = $1` in its WHERE | passed: RLS still hid Bob's rows | passed | **caught** (as the superuser, the page held other companies' orders) | passed | 1 failed |

- Bug 2 failed closed: with no company set, row-level security showed nothing, so it broke the tool instead of leaking.
- Bug 3 shows why the matrix isn't enough on its own. The answer stays correct while RLS is on, but the query has lost its second lock. The query check runs every tool's SQL as a role that bypasses RLS and requires the same answer as through `forTenant`.

## Testing in Claude and ChatGPT

Deployed on 2026-12-24. Production is migrated to 0006, and the role check on step-06 found no problems. I signed up, which created my company, and seeded it with `npm run db:seed:prod -- <my org ID>`: 452 orders and 1,130 lines.

- **Claude:**
  - I paged through orders (5 per page, then the next page, 452 in total).
  - I asked for a summary by month and the top products.
  - I created `SO-2026-0453` for Green Leaf Café: 2 × Arabica Coffee Beans 1kg and 1 × Vanilla Syrup 750ml, 48.90 at catalog prices, and `list_orders` for Green Leaf on 2026-12-24 then found it.
  - An unknown email gave a clear error and saved nothing.
  - "Show my most recent order" returned `SO-2026-0452` (31 Dec 2026), not the new order: the sample data has order dates up to 31 Dec 2026, and `list_orders` sorts by order date.
- **ChatGPT** (the same account, connected over OAuth), in this order (from the ChatGPT conversation and its screenshots):
  - I paged through orders: the 5 most recent, then the next page (10 orders in total).
  - Before any order was created in ChatGPT, the 2026 summary showed 453 orders and 30,565.30. That is the seeded 30,516.40 plus 48.90 for `SO-2026-0453`, the order made in Claude.
  - `list_orders` for "Green Leaf" on 2026-12-24 found `SO-2026-0453`, total 48.90.
  - ChatGPT asked me to confirm before creating another order. After I confirmed, it created `SO-2026-0454` for Green Leaf Café: 2 × Arabica Coffee Beans 1kg = 40.00 and 1 × Vanilla Syrup 750ml = 8.90, total 48.90.
- **Production database after testing** (checked with a query as the owner, filtered to my company's `org_id`): 454 orders and 30,614.20 in revenue, which is 30,565.30 + 48.90. The query confirms `SO-2026-0454` exists for Green Leaf Café on 2026-12-24 with exactly those lines and prices. The database doesn't record which client made an order: that it came from ChatGPT is shown by the ChatGPT conversation, not by the database.
- **Isolation in production.** The step-06 branch holds three companies: demo (452 orders), my step 5 company copied along with the branch (452), and my step 6 company (454 after testing). The tool answers I saw counted only my own company's orders.
- **Hyperdrive:**
  - `npx cf hyperdrive get` shows user `stockroom_connector`, the step-06 direct host, and caching `disabled: true`.
  - The Worker has no connection string at all: its only database binding is `HYPERDRIVE`, so every query goes through it.
  - I also checked `pg_stat_activity` on the step-06 branch for `stockroom_connector` sessions. It showed none. The check ran some time after the last tool call, and Hyperdrive may already have closed its idle connections, so this check neither confirms nor rules out that the calls went through Hyperdrive.
- **A gotcha:** checking counts as `neondb_owner` showed 1,357 orders even with my company set. The owner has BYPASSRLS on Neon, so it sees every company. The connector can't, which is exactly why the Worker never uses the owner.

## Practice

Practice: 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 D, 8 C, 9 C, 10 B, 11 A, 12 D, 13 D, 14 B, 15 C

## Reflection

**1. What I learned:**

Through Step 06, I learned how to build and deploy a production-ready MCP server using Neon PostgreSQL and Cloudflare Hyperdrive. I gained practical experience with database branching, connection pooling, least-privilege roles, transactional order creation, cursor-based pagination, and forced Row-Level Security (RLS). Most importantly, I understood how tenant isolation protects one company's data from being accessed by another.

**2. What was challenging and how I overcame it:**

The most challenging part was implementing and verifying multi-tenant security. I deliberately introduced three security bugs to test my protection mechanisms. The data matrix caught the first two, while the third required an additional query-level security check. By analyzing test failures, fixing the issues, and rerunning the complete test suite, I strengthened my understanding of how multiple security layers work together. I finished with 144 passing tests across 13 test files.

**3. What I will learn next:**

Next, I want to deepen my understanding of production-grade AI systems, advanced MCP security, database performance optimization, automated testing, and scalable multi-tenant architectures. I also want to build more reliable AI-powered applications that solve real-world business problems.
