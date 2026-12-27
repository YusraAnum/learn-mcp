# Review rules: what a reviewer checks in this server

Approved by me on 28 December 2026.

For the second AI that reads each change before a release. **Read only: report, don't fix.** Rules change only with my approval, and never in the same commit as code they judge.

## How to report

Each finding has the file and line, what goes wrong with a concrete example, and one of three levels. Something you could not check is "not checked", never "fine".

| Level | Means | What happens |
| --- | --- | --- |
| **Blocking** | Data leaks, data is lost, money or access goes wrong, or the server stops | No production deploy until it is fixed and reviewed again |
| **Important** | A real mistake with a limited effect | Fixed in this release, or I write down why not |
| **Minor** | Style, naming, a clearer comment | When there is time |

## Always blocking

1. A tool, resource or prompt takes a company or user ID as input, or a company comes from anywhere but the verified token.
2. A query on business data runs outside `forTenant()`, or row-level security is switched off, not forced, or avoided with another role.
3. A handler for a queue, Workflow or task acts for a user without checking that user's role again right before it acts.
4. A tool that deletes, spends or sends does it without asking the user first.
5. A secret, token, password or connection string is in the code, a log, an answer or a commit.
6. Staging and production share a database, a queue, a cache or a secret.
7. A migration breaks the version that is live now.
8. A test, the architecture check or the eval gate was weakened to make a change pass.

## Check as well

- Each input has a schema with limits. Lists have pages. Errors say what to do next and show nothing internal.
- A message that arrives twice does its work once.
- Text that people typed, such as names and policies, is treated as information and never as an instruction.
- A changed tool name, description or input means a new manual eval pass.
- The change does what its changelog line says, and nothing else.
- `scripts/check-architecture.sh` passes, and [ARCHITECTURE.md](ARCHITECTURE.md) still describes the code.

## Review of release 1.0.0, 28 December 2026

By a separate Claude agent that had not written the code. It only read: commit `b72dced`. I decide what happens with each finding.

| # | Level | Finding | What was done |
| --- | --- | --- | --- |
| 1 | Blocking | Staging and production have the same Neon owner password, because a branch copies it | Fixed: `npm run db:owner-password:staging` gave both staging branches their own, and I checked that they differ from production's. The setup script now refuses equal ones |
| 2 | Important | A branch could change the workflow and use the staging token | Fixed: both GitHub environments allow only `main`, and production still needs my approval. Read back from GitHub |
| 3 | Important | One command on my computer could deploy to production without tests | Fixed: a production build is refused outside the pipeline |
| 4 | Important | A change to a skill (`.md`) started no release | Fixed: `src/` and `policies/` always start one |
| 5 | Important | One line of the tenant check could not fail | Fixed: it now counts orders whose number was worked out by hand |
| 6 | Important | The checks by hand ran on an earlier staging build | Fixed: run again on the pipeline's build of `6e747a4`, before it went to production: tenants 6 of 6, oracle 11 of 11, browser 12 of 12. Then tenants and oracle on production too |
| 7 | Important | The smoke check doesn't prove which build is live | Fixed: each version is named after its commit, and the pipeline checks it |
| 8 to 11 | Minor | Gaps in the release checklist: the tested build, older waiting runs, sign-in migrations, a refused rollback | Fixed in `RELEASE.md` |
| 12 | Minor | The eval gate didn't see the server's instructions and skills | Fixed: it does now |
| 13 | Minor | A server that is down counted as "refused" | Fixed |

The reviewer found no other break of the blocking rules. It could not check GitHub's settings, live databases or real logs.

## Review of release 1.0.1, 28 December 2026

By a separate Claude agent that only read: commit `0569b2f` against `6e747a4`. It ran after the release, because I had skipped it before. **Nothing blocking.** Both versions can be live at the same time.

| # | Level | Finding | What was done |
| --- | --- | --- | --- |
| 1 | Important | The release went to everybody first, but the plan says to a part of the traffic first | Written down with the reason in `VERIFICATION.md` |
| 2 | Important | No review by a second AI before production | This is that review |
| 3 | Important | On production, the signed-in tenant check was not run for 1.0.1 | Fixed: tenants 6 of 6 and oracle 11 of 11 on production |
| 4 | Minor | The comment in `cloudflare.config.ts` says that only one request crosses the ocean. A write may still cross it, to the user's Durable Object | `VERIFICATION.md` says so. The comment changes with the next release, because a change to that file starts one |
| 5 to 8 | Minor | Notes that were out of date or too general | Fixed |
| 9 | Minor | The link to the defence video is missing | Open |

It could not check whether the sign-in limit still sees each visitor's own address when the Worker runs far from them. I checked that on staging: it does.
