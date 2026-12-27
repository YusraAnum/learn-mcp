# Production plan: Stockroom sales server, step 18

Status: **approved by me on 27 December 2026**, before any cloud resource was made.

## The three environments

| | Development | Staging | Production |
| --- | --- | --- | --- |
| For | Building and tests, on my computer and in CI | Trying each release before customers see it | Customers |
| Worker | `cf dev`, not deployed | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| Address | `localhost:8787` | `learn-mcp-step-18-staging.learn-mcp-3-a02.workers.dev` | `learn-mcp-step-18.learn-mcp-3-a02.workers.dev` |
| Sign-in database (D1) | Local file | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` |
| Business data (Neon) | A throwaway test Postgres | Branch `step-18-staging`, one for each of the two databases | Branch `step-18`, one for each of the two databases |
| Hyperdrive, caching off | None | `learn-mcp-step-18-staging` and `-staging-enterprise` | `learn-mcp-step-18` and `-enterprise` |
| Settings cache (KV) | Local | `learn-mcp-step-18-staging-settings` | `learn-mcp-step-18-settings` |
| Queues | Local | Three, with `staging` in the name | Three |
| Durable Objects and Workflow | Local | The staging Worker's own | The production Worker's own |
| Secrets | `.dev.vars` | Its own two | Its own two, different values |

**Nothing is shared.** The shared database's two branches are made from the empty `production` branch of a new Neon project, `learn-mcp-3`, and the migrations build each of them. So production's data never reaches staging. The enterprise database's two branches are made from the `production` branch of `stockroom-enterprise-2`, which still holds the test company of step 15. Both environments start with a copy of that company. It is made-up data, and row-level security keeps it from every other company, but a real client's production must start empty. A token from one address is refused at the other, because it names the address it was made for.

**One file decides.** `cloudflare.config.ts` picks every name and ID by mode. An unknown mode stops the build, so a typing mistake can't deploy staging's code with production's databases.

## Custom domain

I don't own a domain, so both use the free `workers.dev` address. The config gets one place for a domain. Adding one later means buying it, adding it to Cloudflare, one line in the config, and connecting every customer again, because sign-in belongs to the address.

## From a commit to production

1. **Every push** runs all tests (587 when I approved this plan, 588 now), the typecheck and the architecture check.
2. **On main**, the same commit is built once for each environment, and staging's build is deployed.
3. **A short check of staging** by the pipeline: it answers, and it refuses a call without a sign-in.
4. **By hand on staging**, signed in as both test users: the oracle comparison, the browser check and a cross-tenant check.
5. **I approve in GitHub.** Until then the production job waits.
6. **Production** gets the build from point 2, not a new one.

**The eval gate.** With a Claude API key, the pipeline would run the automated evals against staging. I have no API credits, so the gate is: the tools' names, descriptions and inputs must be the ones I tested by hand in step 17. If one changes, the release stops until I have done the manual pass again.

## Releasing and going back

- **First release:** everything at once, because there is no older version.
- **Second release, as practice:** a real improvement. In step 17 the trace showed that ChatGPT's calls are slow because the Worker runs in Mumbai and the databases are in Ohio. I ask Cloudflare to run the Worker near the databases and compare the times. It goes to a part of the traffic first, then to all.
- **Practice rollback:** back to the first version, check it, then forward again.
- **A rollback changes code only.** Databases, queues and secrets stay as they are, so a migration must always work with the version before it.

## What I have to do by hand

- Make the Neon branches, and put their connection strings into two private files on my computer.
- Make a Cloudflare token with few rights and put it into GitHub's secrets myself, never into a chat.
- In GitHub: make the environments `staging` and `production`, with me as the approver of production. Both allow only the `main` branch.
- Sign up the two test users in each environment, and connect Claude and ChatGPT to production.

## Cost and limits

All free. After this the Cloudflare account holds 8 of 10 Hyperdrive configs and 4 of 10 D1 databases. Neon allows 10 branches in a project. `learn-mcp-2` had 9, so I made the new project `learn-mcp-3` instead of deleting a branch of a step that may still be graded. Nothing is deleted without my yes.

## What this plan doesn't give

- Alerts: somebody has to look at the logs.
- A second region or a backup that has been tried out.
- A test with many users at once.

## One limit of the pipeline

A Cloudflare token can be limited to one account, but not to one Worker. So the token that deploys staging could also deploy production. What stops that is GitHub, not Cloudflare: only `main` can use the token, and production waits for approval. The branch rule matters, because a branch can change the workflow file. For a client I would put staging and production in two Cloudflare accounts, each with its own token.
