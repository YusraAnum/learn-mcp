# Release checklist: Stockroom sales server

One release, from a commit to production. Work from top to bottom. If a line fails, stop: production stays on the version it has.

## 1. Before the commit

- [ ] The change is in the changelog below, in words a customer would understand.
- [ ] `version` in `src/index.ts` is higher: the last number for a fix, the middle one for something new, the first one when a client has to change something.
- [ ] A new migration, if there is one, also works with the version that is live now. Add columns and tables. Take them away one release later.

## 2. On staging

- [ ] Migrations first, by hand: `npm run db:migrate:all:staging`.
- [ ] Push to `main`. GitHub runs the tests, builds once, deploys to staging and runs the smoke check.
- [ ] Sign in: `npm run login -- alice`, then `npm run login -- bob`. A sign-in lasts an hour.
- [ ] `npm run tenants`: no company sees another.
- [ ] `npm run oracle`: the totals are the ones worked out by hand.
- [ ] `npm run browser`: the screens open and show the right numbers.
- [ ] The results are in [VERIFICATION.md](VERIFICATION.md), with the version ID.

## 3. To production

- [ ] A review by a second AI, following [REVIEW.md](REVIEW.md). Nothing blocking is open.
- [ ] Migrations first, by hand: `npm run db:migrate:all:prod`.
- [ ] Write down the version ID that is live now. It is the way back.
- [ ] In GitHub, open the run and approve **production**. It gets the build that was made before staging, not a new one.
- [ ] `npm run smoke -- production` passes. The pipeline runs it too.
- [ ] Ask one real question in Claude and one in ChatGPT.

**The first time only:** a new Worker has no secrets yet, and the pipeline doesn't hold them. So the production Worker is created once by hand, with its own `BETTER_AUTH_SECRET` and `CONFIRMATION_KEY`. Later deploys keep them.

**A risky change goes to a part of the traffic first.** The approved job gives it to everybody at once, so for a risky change don't approve it. Upload the version without traffic, give it 10%, watch for 15 minutes, then 100%:

```bash
npx cf workers versions create --prebuilt --mode production
npx cf workers deployments create --worker learn-mcp-step-18 --strategy percentage \
  --versions '[{"version_id":"<OLD>","percentage":90},{"version_id":"<NEW>","percentage":10}]'
```

Both versions use the same databases and queues at the same time, so both must work with them.

## 4. What to watch in the first 30 minutes

| Look at | Where | Go back if |
| --- | --- | --- |
| Failed tool calls | Workers logs, `outcome` other than ok | More than 2% fail, or one tool fails every time |
| Speed | The `cf.tool` time in the traces | Twice as slow as before |
| Refused sign-ins | 401 on `/mcp` with a token | Customers who were connected are turned away |
| Background work | The dead-letter queue | A message lands in it |
| Another company's data | Any report from anybody | At once, without waiting for a second report |

## 5. Going back

```bash
npx cf workers versions list --worker learn-mcp-step-18
npx cf workers deployments create --worker learn-mcp-step-18 --strategy percentage \
  --versions '[{"version_id":"<OLD>","percentage":100}]'
npm run smoke -- production
```

**Go back first, look for the cause afterwards.**

What going back does not do:

- It changes the code only. Data, database tables, queues and secrets stay as they are. A wrong order that was saved stays saved.
- It can't cross a change to a Durable Object class, or return to a version whose database or queue was deleted.
- Work that is already running, such as a report, goes on. Check its result.

## Changelog

### 1.0.0, 27 December 2026

- The first production release, with everything from steps 1 to 17.
