# Step 18 notes: Production deployment and cross-client testing

Live server: https://learn-mcp-step-18.learn-mcp-3-a02.workers.dev/mcp
Staging server: https://learn-mcp-step-18-staging.learn-mcp-3-a02.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 5.3 · total 5.3 (from the timestamps of the build chat)

The plan is in `plan.md`, the release checklist and changelog in `RELEASE.md`, the review rules and findings in `REVIEW.md`, the 15 test prompts with their results in `TEST-PLAN.md`, and the evidence for the released commit in `VERIFICATION.md`.

## Setup

Copied from step 17 on 2026-12-27. Staging and production each have their own Worker, D1, KV, queues, Hyperdrive configs (caching off), Workflow and secrets in the Cloudflare account `learn-mcp-3`, and their own branch in each of the two Neon projects: `step-18-staging` and `step-18`. `environments.ts` holds the IDs and no secret.

A push to `main` runs the tests, builds once for each environment, deploys to staging and checks it. Production gets its build only after I approve it in GitHub.

## What I decided, and why

- **I approve every production release myself.** GitHub asks me, and only `main` can reach either environment.
- **My review rules in `REVIEW.md`.** A second AI reviewed release 1.0.0 against them and found 13 things.
- **Staging has its own database owner password.** The review found that both environments had the same one, so a leak on staging would have opened production.
- **Alice in Claude and Bob in ChatGPT.** Each app then shows only its own company's data.
- **Release 1.0.1 runs the server next to its database.** A sales summary took about 1.5 seconds inside the server before, and 0.1 second after.

## What is not perfect

- The eval gate stops a release when a tool's description changed and nobody tested it again. It doesn't run the evals: I have no Claude API credits.
- The Cloudflare token for GitHub can change every Worker in the account, because Cloudflare can't limit it to one. It has only the permissions it needs, and it runs out after 90 days.
- Production's database owner password is still the one of the Neon branch it was copied from.
- The enterprise database still holds a test company copied from step 15.

## Results

- 588 of 588 tests, typecheck and architecture check pass, on my computer and in GitHub.
- 15 of 15 prompts pass in Claude and in ChatGPT on production (release 1.0.0), and all 31 tools ran in both. Three of the four with a screen also pass in Claude Desktop.
- On staging: tenants 6 of 6, oracle 11 of 11, browser 12 of 12.
- Release 1.0.1 went live for everybody first. Then I practised going back, which took 4 seconds. After that, 1.0.1 ran on 10% of the calls for 15 minutes, and then on all of them.

Screenshots: `claude.png` and `chatgpt.png` (prompt 2, the sales chart from the production server).

Defence video:

## Practice

Practice: 1 B, 2 A, 3 C, 4 C, 5 B, 6 A, 7 C, 8 C, 9 A, 10 B, 11 D, 12 D, 13 A, 14 A, 15 B

## Reflection

**What I learned:** In this step, I learned how to deploy an MCP server safely to production and manage separate staging and production environments. I understood the importance of keeping databases, secrets, and resources separate. I also learned how CI/CD pipelines, manual approvals, release reviews, and rollbacks help make deployments safer. Testing the server in both Claude and ChatGPT helped me understand why cross-client testing is important.

**What was hard and how I handled it:** The most challenging part was managing separate resources and making sure both environments remained secure. During the review, I found issues with shared database credentials and improved the setup by giving staging its own database owner password. I also worked on the release process, checked all 31 tools in both clients, and verified that all tests were passing. Another challenge was the lack of Claude API credits for running automated evals, so I documented this limitation and used the available checks.

**What I want to learn next:** I want to learn more about automated evaluations, production monitoring, and advanced CI/CD workflows. I also want to improve my understanding of MCP security and make future deployments more reliable and efficient.
