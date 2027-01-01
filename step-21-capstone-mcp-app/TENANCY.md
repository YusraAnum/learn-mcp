# Tenancy decision record: moiz-stockroom-inventory (step 21)

A *tenant* is one customer company. One deployment serves them all, and no company may ever see another's data.

## The three ways to keep data apart

| | Shared tables + row-level security (pool) | A schema per company (bridge) | A database per company (silo) |
| --- | --- | --- | --- |
| **Isolation** | By policy on every row. One wrong policy or a role that bypasses it leaks | By schema name (`search_path`). One wrong path leaks | Separate database, role password and connection. Strongest |
| **Cost** | Lowest: small companies cost almost nothing | Low, but the catalog grows with every company | Highest: compute and storage per company |
| **Migrations** | One run | One run per schema; 800 companies means 800 runs that can drift | One run per database, so it must be automated |
| **Noisy neighbours** | Share one compute; need per-company limits | Same | None between databases |
| **Backups and restore** | Restoring one company means picking its rows out of a shared backup | Easier, one schema | Simple: restore or branch that database alone |
| **Compliance** | Hard to satisfy "our data in its own database" or a region | Usually not enough | Satisfies it |
| **Closing a company** | Delete its rows in every table | Drop the schema | Delete the database |

## Decision

- **Shared tables with forced row-level security for every company.** A kiryana store is small and has no rule that asks for a database of its own, and one migration updates them all.
- **No dedicated database now, but the way there stays open.** The router in `src/db.ts` reads the `tenants` table, which is empty today. A bigger shop that must have its own database needs a Neon project, a Hyperdrive binding and one row in that table, and no tool changes. The tests use a second database to prove it works.
- **No schema per company.** It has the migration cost of many databases without their isolation.

## How a request finds its data

1. The token is checked. It names one company, chosen when the user connected. There is no tool to switch.
2. `src/tenant/context.ts` reads, on every request, whether the user is still a member, their role, and which database the company is in.
3. The tool gets that context. No tool has an input for a company or a user.
4. `src/db.ts` sets the company for one transaction. An unknown database is an error; it never falls back to the shared tables.

| Place that touches company data | How it gets the company |
| --- | --- |
| Business tables (Neon) | `forTenant(tenant)`: `org_id = $1` in the query, and row-level security behind it |
| Members and invitations (D1) | `tenant.orgId` in every lookup. D1 has no row-level security, so tests cover each tool |
| Audit log | `forTenant(company)`. The Worker can only add and read |
| Rate limit, used confirmations (Durable Objects) | One `UserState` per user per company, named `org:<orgId>:user:<userId>` by one file |
| Events (`events/poll`) | `forTenant(tenant)`, like a tool. No parameter names a company, and a cursor is a place in the caller's own list |
| Confirmations | The seal holds the company and the user |
| Logs | Company ID, request ID, tool, error name and code. No rows, names or emails |

## Roles

| Role in the sign-in database | In the shop | May |
| --- | --- | --- |
| `admin` | Manager (Moiz) | Everything staff may, and approve, change reorder levels, invite, remove, read the audit log |
| `member` | Staff (helper) | See stock, record deliveries and the day's sales, send requests |

The role is read from the database on every call, so a demotion counts on the next one.

## A company's life

- **Created** when a user signs up; that user is its admin.
- **Invited:** an admin calls `invite_member`. The person signs in at `/invitations` and accepts.
- **Working in another company:** disconnect, connect again, choose it.
- **Removed:** `remove_member` deletes the membership and cancels invitations that person sent. Their next call is refused.
- **Closed:** no tool or script for this yet. Delete the memberships and invitations first (access stops at once), then its rows in every business table, then the company, and record who did it and when.

## Limits

- **The server sends no email.** An invitation counts only for a verified email address, and nothing verifies one yet, so an operator must confirm the person owns the address and set `emailVerified` in D1 by hand.
- **Two admins removing each other at the same moment** could leave a company with no admin. Nobody gains access, but an operator would have to repair it.
- **One extra database read per request**, to find the company's database. It is the price of a change taking effect on the next call.
- **The rate limit is per user, not per company.**

## Isolation tests

`test/tenancy/cross-tenant.test.ts` tries to cross in both directions, `test/tenancy/company-life.test.ts` covers joining, demotion and removal, and `test/security/` covers confirmations and the audit log. 

Results on 1 January 2027, all passing:

| Attempt | What happens |
| --- | --- |
| Every tool that reads, as Alice, next to another shop in the same tables and one in its own database | Nothing of theirs appears |
| Every stock tool that changes something, given another shop's product, supplier, order or request | Refused, with the same words as for one that doesn't exist. No row changes in either shop |
| A supplier saved under a name the other shop uses | A new one in Alice's shop. Theirs keeps its number |
| A delivery reminder started with another company's ID | It finds no order there and changes nothing in either company |
| SQL without a `WHERE`, on each of the nine stock tables | Only the caller's rows |
| SQL that writes a row for another shop | Refused by row-level security (42501) |
| SQL that adds an entry for another shop's product under Alice's own company | Refused by the foreign key, which includes the company (23503) |
| A company or user ID added to a tool's input | Changes nothing |
| A token edited to name another company | 401 |
