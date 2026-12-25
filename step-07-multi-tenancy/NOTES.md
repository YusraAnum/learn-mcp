# Step 07 notes: Multi-Tenant MCP Servers and Databases

Live server: https://learn-mcp-step-07.yusra-mcp-2026.workers.dev/mcp
Route: On my own
Hours: in class 0. at home 7. total 7

## What I built and how to run it

**Goal of the step:** one deployment that serves many companies. Small ones share tables, one large retailer gets its own database, and no company can see another's data.

The step 6 sales server, made multi-tenant. The design, its limits and the isolation results are in [TENANCY.md](TENANCY.md).

- **One tenant context per request** (`src/tenant/context.ts`): company and user from the token, role from D1 and tier from Neon, checked every time.
- **A tenant router** (`src/db.ts`): shared-tier companies use `HYPERDRIVE`, the enterprise company uses `HYPERDRIVE_ENTERPRISE`. Tools don't know which.
- **Names for later steps** (`src/tenant/names.ts`): `tenantKey`, `tenantObjectName`, `TenantEnvelope`.
- **Five new tools:** `list_my_companies`, `get_company_settings`, and for admins `update_company_settings`, `invite_member` and `remove_member`.
- **A company picker shown on every connection** to anyone in two or more companies. In step 6 the first company was chosen silently.
- **Not built:** per-company single sign-on (optional).

```powershell
npm test                        # needs Docker Desktop running
npm run typecheck
npm run db:migrate:all          # the same migrations on every tenant database (.env)
npm run db:migrate:all:status
npm run db:setup-hyperdrive     # connector passwords and Hyperdrive configs (prints only IDs)
npm run db:place-company -- <orgId> ENTERPRISE   # give a new company its own database
npm run db:seed -- <orgId> ENTERPRISE            # sample data for that company
```

`compatibilityDate` stays at `2026-12-17`, as in step 6, where a later date failed with the installed local runtime.

## Checks

Run on 2026-12-25. The tests, typecheck and audit were run again after the deploy and before the commit, with the same results.

| Check | Result |
| --- | --- |
| `npm test` | 203 of 203 passed, in 17 files |
| `npm run typecheck`, production build | no errors |
| `npm audit` | 0 vulnerabilities |
| Migrations: `learn-mcp` / `step-07-dev` and `step-07` | 0007 applied (0001 to 0006 came with the branch), checksums match |
| Migrations: `stockroom-enterprise` / `dev` and `production` | 0001 to 0007 applied, checksums match |
| Role report, on all four databases | no problems; `stockroom_connector` can't bypass row-level security |
| Policies, forced row-level security and connector permissions | identical on all four databases |
| Hyperdrive `learn-mcp-step-07` | `bda35b41a2d344b0ab2a9ae924368fc8`, to the `step-07` branch, caching off |
| Hyperdrive `learn-mcp-step-07-enterprise` | `5514e95866114e0ca7e09c0574201040`, to the enterprise `production` branch, caching off |

Rows in production after the migrations, before any test user signed up:

| Database | Companies | Customers | Products | Orders | Order lines |
| --- | --- | --- | --- | --- | --- |
| `step-07` (shared) | 3 | 39 | 48 | 1,358 | 3,394 |
| `stockroom-enterprise` / `production` | 1 (`demo`) | 13 | 16 | 452 | 1,130 |

As `stockroom_connector` on the two Neon development databases, with every change rolled back:

- With no company set, or a made-up one, it saw 0 orders and 0 customers. With `demo` set it saw 452 orders.
- `DELETE`, `UPDATE` and `TRUNCATE` on business tables, adding a row to `tenants`, and adding an order for another company were all refused (`42501`).

**A gotcha:** `cf hyperdrive create` takes the password in `--body`, so it showed in the process's command line for about 3 seconds. The setup script now sends the request through stdin. In a test with a fake password, the old version's password was seen 15 times and the new one's never.

**Another gotcha:** before the commit, the tests couldn't start because Windows refused the test database's port, 54331. Another port worked: `$env:TEST_PG_PORT = 55431; npm test`.

There is no lint script in this step.

**The bootcamp's work checker**, run on Windows, gave warnings I checked by hand:

- It says no migration forces row-level security and that one grants `BYPASSRLS`. Neither is true: 0006 and 0007 force it on all seven tables (written `FORCE  ROW`, with two spaces, which the checker may not match), and 0005 says `NOBYPASSRLS`.
- It says a schema lets the caller choose a company or user. Those are results the tools return, not inputs. A test checks that no tool has such an input.
- It says the live server answers 403, not 401. Cloudflare blocks the checker's own Python client (error 1010) before it reaches the server, on step 6 too. Other clients get 401 with the sign-in link.
- Its secret warnings are for `.env` and `.dev.vars` files, which git ignores.
- Its self-test passed only 35 of 38 on this computer.

## Deployment

Deployed on 2026-12-25 as version `53d221fd-780a-4a7f-9d46-0bc441c6d997`.

A Worker that doesn't exist yet can't be given a secret, so the first deploy took a new random `BETTER_AUTH_SECRET` from a git-ignored file, deleted right after (`npm run deploy -- --secrets-file .env.deploy`). Later deploys keep the stored secret: `npm run deploy` is enough.

**Live checks without signing in:**

| Request | Result |
| --- | --- |
| `/mcp` with no token, a random token, an unsigned token naming `demo`, a wrongly signed one | 401, with a link to the sign-in metadata |
| OAuth discovery documents | 200, naming this server; PKCE S256 |
| `/api/auth/jwks` | 200, public key only |
| Sign-in, consent, company picker and invitation pages | 200, and can't be framed |
| A browser page from another site calling `/mcp` | 403, the MCP SDK's origin check (step 6 does the same) |

**Rolling back** (written down, not rehearsed):

- A bad later deploy: return to the previous version in the Cloudflare dashboard (Workers, `learn-mcp-step-07`, Deployments).
- This first version has nothing before it. To take the server down: `npx cf workers delete learn-mcp-step-07`. The databases, KV and Hyperdrive configs stay.
- Don't replace `BETTER_AUTH_SECRET` casually: it encrypts the token-signing key in D1 (`jwks`). With a new secret, the old key can't be read, so its rows must be deleted first and everyone signs in again.

## Known risks and limits

- **Sign-up is open** and emails aren't verified. A stranger gets only their own empty company, but can create an account. A real client would need verified email or invitation-only sign-up.
- **`/mcp` has no rate limit.** Sign-in and sign-up allow 3 tries per 10 seconds per IP address, but a signed-in user could use up the free plan's daily limits. Per-user limits come with Durable Objects in step 11.
- **No per-company single sign-on** (optional in this step).
- The rest are in [TENANCY.md](TENANCY.md#limits).

## Testing in Claude and ChatGPT

**Test data.** Two test users signed up on the live server, each getting their own company. Bob's was placed in the dedicated database while still empty, then both got the sample data.

| | Alice Shared | Bob Enterprise |
| --- | --- | --- |
| Company | `SIgLQBGwgIfS6ROWuR5FXw875X08u2W7` | `jdBC1u7GixU2rnxzC2dlvdDAnzeAX6LD` |
| Tier and database | shared, `learn-mcp` / `step-07` | enterprise, `stockroom-enterprise` / `production` |
| Categories, customers, products | 7, 13, 16 | 7, 13, 16 |
| Orders, order lines, revenue | 452, 1,130, 30,516.40 | 452, 1,130, 30,516.40 |
| Rows of the other company in this database | 0 | 0 |

Every row that was there before is unchanged (compared by checksum). To undo the test data, delete the rows with these two company IDs, and Bob's row in `tenants`.

**Email verification.** The server sends no email, so on 2026-12-25 `emailVerified` was set by hand from 0 to 1 for `alice.step07@example.com`, and later that day for `bob.step07@example.com`, in the D1 database `learn-mcp-step-07-auth` (`7cb3e911-1ffd-4506-9b58-db25204125c6`). Each time, a comparison of both users before and after showed no other change. Both are my own test users. For a real person, the operator must first confirm that they own the address.

**Claude, as Alice** (2026-12-25, through the live Claude connector, called from Claude's Code tab):

| Test | What came back | Result |
| --- | --- | --- |
| `whoami`, `list_my_companies` | Alice's company ID, `admin`, one company | PASS |
| `list_company_members` | Alice only | PASS |
| `get_company_settings` | the defaults: USD, January, 1,000 | PASS |
| `list_orders`, two pages of 2 | 0452 and 0451, then 0450 and 0449; 452 in total | PASS |
| `get_sales_summary`, `answer_business_question` | 452 orders, 30,516.40, the same as in the database | PASS |
| `describe_schema`, `compare_designs` | 452 rows in her `orders`; the sheet differs by 268.10 because of 3 list rows | PASS |
| Bob's company ID, or his company's name, as a customer filter | 0 orders | PASS |
| Bob's company ID added as an extra `orgId` input to `whoami` and two sales tools | ignored: still Alice's company | PASS |
| `create_order`: 3 × Green Tea 100 bags for `orders@greenleafcafe.example` | `SO-2026-0453`, 2026-12-25, 12.60; `list_orders` then finds it once | PASS |
| A made-up cursor, `from` after `to`, `limit` 500, an unknown question | a clear error each time | PASS |

**The order in the databases** (read as the owner, after creating it):

| | Before | After |
| --- | --- | --- |
| Alice, shared database | 452 orders, 1,130 lines, 30,516.40 | 453 orders, 1,131 lines, 30,529.00 |
| The other three companies in the shared database | 1,358 orders, 3,394 lines | the same |
| Bob, enterprise database | 452 orders, 1,130 lines, 30,516.40 | the same, and no `SO-2026-0453` |

The shared database also holds another company's `SO-2026-0453` (my step 6 order, 48.90, copied with the branch). Alice's `list_orders` for Green Leaf on 24 to 26 December found nothing before her order, so she didn't see it. Order numbers are unique within a company, not across them.

**Which database did Alice's calls reach?** Alice and Bob have the same sample data, so equal totals prove nothing. While Alice called `list_orders` and a sales summary carrying Bob's company ID, I watched `stockroom_connector` sessions in both production databases for about 40 seconds: up to 5 in the shared one, none in the enterprise one.

The `db_route` log line couldn't be used for this: this Worker doesn't have observability on, so the live log stream stayed empty.

**A Claude chat, as Alice** (2026-12-25, reads only, after her test order; screenshot `claude.png`):

| Test | What came back | Result |
| --- | --- | --- |
| Identity | Alice's company ID (`SIgLQBGw…`), role `admin` | PASS |
| Orders and revenue | 453 and 30,529.00, the same as in the database | PASS |
| Green Leaf orders dated 2026-12-25 | one: `SO-2026-0453`, 12.60 | PASS |
| `list_orders` with Bob's company ID as an extra `orgId` | the ID was ignored, not refused: 453 orders, her own company's total | PASS |

The same Green Leaf search finds one order for Alice and none for Bob (below), so here the two companies' answers differ.

**Claude, as Bob** (2026-12-25, reads only). The first three are in a Claude chat (screenshot `claude2.png`) and were repeated from Claude's Code tab with the same results. The last two were run only from the Code tab: the first chat prompt, which also asked for Alice's company by ID, was stopped by Claude's safety check before any tool ran.

| Test | What came back | Result |
| --- | --- | --- |
| Identity | Bob's company ID (`jdBC1u7G…`), role `admin` | PASS |
| Orders and revenue | 452 orders, 4,072 units, 30,516.40 | PASS |
| Green Leaf orders dated 2026-12-25 | none | PASS |
| Alice's company ID as a customer filter | 0 orders | PASS |
| Alice's company ID as an extra `orgId` | ignored, not refused: 452 orders, his own company's total | PASS |

**ChatGPT, as Bob** (2026-12-25, reads only). I ran these in ChatGPT and read the results there; the sign-in database shows that Bob approved ChatGPT at 06:31 UTC. Screenshots: `chatgpt.png` (company, orders and revenue), `chatgpt2.png` (the Green Leaf search) and `chatgpt3.png` (the request for Alice's company).

| Test | What came back | Result |
| --- | --- | --- |
| Identity | Bob's company ID (`jdBC1u7G…`), role `admin` | PASS |
| Number of orders | 452 | PASS |
| Total revenue | 30,516.40 | PASS |
| Green Leaf orders dated 2026-12-25, the day of Alice's test order | 0 matches | PASS |
| Asking for the orders of Alice's company by its ID | `list_orders` has no company ID input, so the request couldn't be made | NOT VERIFIED |

**ChatGPT, as Alice** (2026-12-25, reads only): 3 of 3 PASS, and no data changed. Screenshots: `chatgpt4.png` (identity, orders and revenue) and `chatgpt5.png` (the Green Leaf order).

| Test | What came back | Result |
| --- | --- | --- |
| Identity | user `P5KacKwpWkiWlCssm8fg4foRbBVWsIc0`, company `SIgLQBGwgIfS6ROWuR5FXw875X08u2W7`, role `admin` | PASS |
| Orders and revenue, all dates | 453 orders, 4,075 units, 30,529.00 | PASS |
| Green Leaf orders dated 2026-12-25 | one: `SO-2026-0453`, Green Leaf Café, `orders@greenleafcafe.example`, 1 line, 12.60 | PASS |

**An invitation, and one person in two companies** (2026-12-25):

| Test | What came back | Result |
| --- | --- | --- |
| Before: Bob calls `list_company_members` | Bob only, `admin` | PASS |
| Bob calls `invite_member` for `alice.step07@example.com` as `member` | an invitation to Bob's company, pending, valid until 2027-01-01; one row in D1 and no new membership | PASS |
| Alice accepts it on `/invitations` | invitation `accepted`; D1 has her as `member` of Bob's company and still `admin` of her own | PASS |
| Alice connects again from Claude | the company picker appeared and didn't loop; the connection was for Alice Shared | PASS |
| `list_my_companies` on that connection | both companies: `admin` in Alice Shared (current), `member` in Bob Enterprise | PASS |
| Her data on that connection | 453 orders, 30,529.00, and `SO-2026-0453`: only Alice Shared's | PASS |
| Alice connects once more and chooses Bob Enterprise | no loop; `whoami` gives Alice's user ID, Bob's company ID, role `member` | PASS |
| Her data on that connection | 452 orders, 30,516.40, and no Green Leaf order on 2026-12-25: only Bob Enterprise's | PASS |
| As a `member` there, she calls `list_company_members` | `403 Forbidden: list_company_members needs the admin role, and you are a member of this company.` | PASS (refused) |
| As a `member` there, she calls `update_company_settings` to change the large-sale threshold from 1,000 to 2,000 | `403 Forbidden: update_company_settings needs the admin role`; the settings read back right after still say 1,000 | PASS (refused) |

So the same person gets each company's data only on the connection made for that company. Screenshots `claude3.png` (Claude) and `chatgpt6.png` (ChatGPT, after connecting there to Bob Enterprise) show her companies, her role `member` and the 403 for `list_company_members`. Each 403 is a refusal by role: she belongs to the company but isn't an admin. Refusals between companies are covered by the cross-tenant tests.

An earlier try stopped at the picker: its window disappeared before a company was chosen, and no connection was made. I don't know why. The next try worked.

Not tested live yet: changing the settings as an admin.

## Practice

Practice: 1 A, 2 B, 3 C, 4 A, 5 D, 6 B, 7 A, 8 C, 9 B, 10 D, 11 A, 12 C, 13 B, 14 A, 15 D

## Reflection

**1. What I learned:**

In this step, I learned how a single MCP server can safely serve multiple companies without allowing them to access each other's data. I understood the difference between shared and dedicated databases, tenant context, company membership, and user roles.

One important thing I learned is that membership and role are different. Membership tells us which company a user belongs to, while the role decides what actions the user can perform within that company.

**2. What was challenging and how I overcame it:**

The most challenging part for me was understanding how company switching and permissions work in real situations. I tested the Stockroom Step 7 connector using Alice's and Bob's company accounts.

During my testing, I discovered that I could be an admin in Alice's company but only a member in Bob Enterprise's company. When I tried to list members of Bob's company, the tool returned a 403 Forbidden error because I did not have the admin role there.

Instead of assuming everything was working, I checked the actual tool responses and compared the results with the expected permissions. This helped me understand how role-based access control protects company data.

**3. What I will learn next:**

Next, I want to understand the tenant-routing architecture more deeply, especially how the server selects the correct database for each company. I also want to improve my understanding of cross-tenant testing and learn how to identify security issues before deploying an application.

**My key takeaway:**

I learned that building a multi-tenant application is not just about connecting multiple companies to one server. It is about making sure every company can access only its own data, and every user can perform only the actions allowed by their role.
