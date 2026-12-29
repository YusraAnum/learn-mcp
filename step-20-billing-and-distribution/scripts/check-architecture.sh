#!/usr/bin/env bash
# Checks the rules in ARCHITECTURE.md that a text search can check. Run it from
# anywhere: bash scripts/check-architecture.sh. CI runs it on every push.
#
# What it can't catch:
#   - It reads text, not meaning. A driver loaded under a built-up name
#     (import("p" + "g")), or a secret read through a renamed variable, passes.
#   - It sees who imports the driver directly, not what a package we install does.
#   - It doesn't know if a query inside forTenant() is right, or if a row-level
#     security policy is missing. The cross-tenant tests check that.
#   - A comment that names a forbidden thing can fail it. Better too strict.
#   - Rule 5 looks in src/tools, where the inputs are. An input written straight
#     into src/index.ts would pass.
#   - It checks this folder's files, not the settings in Cloudflare or Neon.
# test/node/architecture.test.ts holds finer rules, which need more than a search.
set -uo pipefail
cd "$(dirname "$0")/.." || { echo "ERROR: can't open the step folder"; exit 2; }

failed=0

# A search over nothing finds nothing and would pass. So every place must exist
# and hold files before any rule counts.
for place in src src/tools src/skills src/tenant src/security src/auth src/state src/db.ts src/tenant/names.ts src/auth/auth.ts src/security/confirm.ts src/billing/stripe.ts src/billing/store.ts src/billing/webhook.ts widgets; do
  if [ ! -e "$place" ] || [ -z "$(find "$place" -type f -not -path '*/dist/*' | head -1)" ]; then
    echo "ERROR: $place is missing or empty, so the rules can't be checked"
    exit 2
  fi
done

# rule "<rule>" "<pattern>" "<what may match, as a regex on file:line:text>" <places to search...>
rule() {
  local name="$1" pattern="$2" allowed="$3"; shift 3
  local found status
  found=$(grep -rnE --include='*.ts' --include='*.tsx' --exclude-dir=dist -e "$pattern" "$@")
  status=$?
  # grep answers 0 for found, 1 for not found, and 2 or more when it couldn't search.
  if [ "$status" -gt 1 ]; then echo "ERROR: the search for \"$name\" failed"; exit 2; fi
  # If the allowed file no longer does it either, the pattern is out of date and proves nothing.
  if [ -n "$allowed" ] && ! grep -qE "^($allowed)" <<<"$found"; then
    echo "ERROR: \"$name\": not found even where it is allowed ($allowed). Is the pattern out of date?"
    exit 2
  fi
  local bad="$found"
  [ -n "$allowed" ] && bad=$(grep -vE "^($allowed)" <<<"$found")
  if [ -n "$bad" ]; then
    echo "FAIL  $name"
    # shellcheck disable=SC2001
    sed 's/^/        /' <<<"$bad"
    failed=1
  else
    echo "ok    $name"
  fi
}

Q="[\"'\`]"
rule "1a. Only src/db.ts imports the database driver" "(from|import|require\()[[:space:]]*\(?${Q}(pg|pg/[^\"']*|postgres|@neondatabase/[^\"']*)${Q}" 'src/db\.ts:' src widgets
rule "1b. Only src/db.ts sets the company or opens a transaction" "set_config\(|${Q}(BEGIN|COMMIT|ROLLBACK)" 'src/db\.ts:' src
rule "2a. Only src/tenant/names.ts builds a name that starts with a company" "${Q}org(:|${Q},)" 'src/tenant/names\.ts:' src
rule "2b. Only src/state/index.ts picks a Durable Object" "USER_STATE|COMPANY_USAGE" 'src/state/index\.ts:' src
rule "3a. Only src/auth/auth.ts reads the sign-in key" "\.BETTER_AUTH_SECRET|\[${Q}BETTER_AUTH_SECRET" 'src/auth/auth\.ts:' src
rule "3b. Only src/security/confirm.ts reads the confirmation key" "\.CONFIRMATION_KEY|\[${Q}CONFIRMATION_KEY" 'src/security/confirm\.ts:' src
rule "3c. Only src/db.ts reads a connection string" "\.connectionString" 'src/db\.ts:' src
rule "3d. Only src/billing/stripe.ts reads the Stripe secrets" "\.STRIPE_(SECRET_KEY|WEBHOOK_SECRET)|\[${Q}STRIPE_(SECRET|WEBHOOK)" 'src/billing/stripe\.ts:' src
rule "4a. Screens take only the *-output.ts files from the server" "from ${Q}(\.\./)+src/" "widgets/[^:]+:[0-9]+:.*from ${Q}(\.\./)+src/tools/[a-z-]+-output(\.ts)?${Q}" widgets
rule "4b. Nothing imports src/index.ts" "from ${Q}(\.\./|\./)+(src/)?index(\.ts)?${Q}" '' src widgets
rule "5. No tool takes a company or user ID as input" "(orgId|org_id|userId|user_id|tenantId|tenant_id|tenant)${Q}?[[:space:]]*:[[:space:]]*z\." '' src/tools
rule "6a. Only src/billing/store.ts writes a company's plan" "(INSERT INTO|UPDATE|DELETE FROM)[[:space:]]+company_billing" 'src/billing/store\.ts:' src
rule "6b. Only src/billing/webhook.ts changes a plan" "applyChange\(" 'src/billing/(webhook|store)\.ts:' src

if [ "$failed" -ne 0 ]; then
  echo
  echo "Architecture check FAILED. The code or the rule is wrong: a person decides which."
  echo "Never change a rule in ARCHITECTURE.md and the code it governs in one commit."
  exit 1
fi
echo
echo "Architecture check passed."
