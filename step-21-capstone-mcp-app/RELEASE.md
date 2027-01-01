# Release checklist: moiz-stockroom-inventory

One change, from a commit to the live app. Work from top to bottom. If a line fails, stop: the live app stays on the version it has.

Staging is a second copy of the app with its own sign-in, its own Neon project and made-up data. Moiz's stock and his suppliers' phone numbers are never copied there.

## 1. Before the commit

- [ ] The change is described in `NOTES.md`.
- [ ] A new migration, if there is one, also works with the version that is live now. For a while the old app runs on the new database, and going back changes only the app. So add columns that may be empty, and take old ones away one release later.

## 2. On staging

- [ ] Migrations first, by hand: `npm run db:migrate:all:staging`. For a new file in `migrations/` (sign-in): `npx cf d1 migrations apply <staging authDb in environments.ts>`.
- [ ] `npm run db:roles:staging` finds no problem.
- [ ] Push to `main`. GitHub runs the tests, builds once, deploys to staging and runs the smoke check.
- [ ] Signed in on staging (`npm run login -- alice`, then `bob`): `npm run tenants` shows that no shop sees another.
- [ ] The changed part works in a real AI app connected to staging, and the old alerts, orders and stock are still there.

## 3. To production

- [ ] A way back for the data: note the time. Neon can restore a branch to that moment, for as long as the project's history setting allows. Check that setting.
- [ ] Migrations first, by hand: `npm run db:migrate:all:prod`, then `npm run db:roles:prod`.
- [ ] Write down the version that is live now: `npm run live -- production`. It is the way back for the app.
- [ ] Reject every older run that still waits in GitHub. Approving one later would put the old code back.
- [ ] In GitHub, open the run and approve **step-21-production**. It gets the build that was made before staging, not a new one.
- [ ] The last steps pass: this commit's build is live, and the smoke check.
- [ ] One real question in Claude.

A production build on a computer is refused unless `PRODUCTION_BY_HAND=yes` is set. It is for an emergency, when GitHub is down.

## 4. Going back

```bash
npx cf workers versions list --worker learn-mcp-step-21
npx cf workers deployments create --worker learn-mcp-step-21 --strategy percentage \
  --versions '[{"version_id":"<OLD>","percentage":100}]'
npm run live -- production
npm run smoke -- production
```

Go back first, look for the cause afterwards. It changes the app only: the database, the secrets and what people recorded stay as they are. Delivery reminders that are asleep go on.
