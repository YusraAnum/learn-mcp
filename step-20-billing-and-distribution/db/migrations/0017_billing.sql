-- 0017: plans and payments (step 20). What a company pays Stockroom for, so all
-- of it lives in the SHARED database, like tenants, also for a company whose
-- sales are in a database of its own.
--
-- company_billing    the company's plan now. No row means the Free plan.
-- checkout_sessions  every Stripe payment page we opened, and for which company.
-- stripe_events      every Stripe message we dealt with, so none counts twice.
-- stripe_routes      which company a Stripe ID belongs to (see below).

CREATE TABLE company_billing (
  org_id                 text        PRIMARY KEY CHECK (org_id <> ''),
  plan                   text        NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'team')),
  status                 text        NOT NULL DEFAULT 'none' CHECK (status IN ('none', 'active', 'past_due', 'unpaid', 'ended')),
  stripe_customer_id     text,
  stripe_subscription_id text,
  renews_at              timestamptz,  -- the end of the period that is paid for
  ends_at                timestamptz,  -- set when the subscription was cancelled but still runs
  last_event_at          timestamptz,  -- when Stripe made the newest change we applied
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (plan = 'free' OR (stripe_subscription_id IS NOT NULL AND status IN ('active', 'past_due')))
);

CREATE TABLE checkout_sessions (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  session_id   text        NOT NULL CHECK (session_id <> ''),
  plan         text        NOT NULL CHECK (plan IN ('pro', 'team')),
  created_by   text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  completed_at timestamptz,
  PRIMARY KEY (org_id, session_id)
);

CREATE TABLE stripe_events (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  event_id    text        NOT NULL,
  type        text        NOT NULL,
  happened_at timestamptz NOT NULL,  -- Stripe's own time, not when it reached us
  outcome     text        NOT NULL CHECK (outcome IN ('applied', 'older', 'other_subscription')),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id)
);

-- The same policy as every other business table (0006): enabled and forced.
ALTER TABLE company_billing ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_billing FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_billing FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_sessions FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON checkout_sessions FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE stripe_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_events FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stripe_events FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_billing TO stockroom_connector;
GRANT SELECT, INSERT ON checkout_sessions TO stockroom_connector;
GRANT UPDATE (completed_at) ON checkout_sessions TO stockroom_connector;
GRANT SELECT, INSERT ON stripe_events TO stockroom_connector;
REVOKE TRUNCATE ON company_billing, checkout_sessions, stripe_events FROM PUBLIC, stockroom_connector, CURRENT_USER;

-- A Stripe message arrives with nobody signed in, so no company is set and row-
-- level security hides everything above. The server must first learn WHOSE
-- message it is. That takes one narrow way past row-level security:
--
--   - stripe_routes holds only a Stripe ID and a company. The connector can add
--     a line for its own company, and can't read, change or delete any.
--   - company_for_stripe_id() answers one question about one exact ID. It can't
--     list, search or guess: the IDs are long and random.
--
-- Row-level security here isn't FORCED, on purpose: the function runs as the
-- owner and must see the lines. The connector isn't the owner, so it binds.
CREATE TABLE stripe_routes (
  stripe_id text PRIMARY KEY CHECK (stripe_id ~ '^(cs|sub)_[A-Za-z0-9_]{6,250}$'),
  org_id    text NOT NULL CHECK (org_id <> '')
);
ALTER TABLE stripe_routes ENABLE ROW LEVEL SECURITY;
CREATE POLICY add_own ON stripe_routes FOR INSERT
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT INSERT ON stripe_routes TO stockroom_connector;
REVOKE TRUNCATE ON stripe_routes FROM PUBLIC, stockroom_connector, CURRENT_USER;

CREATE FUNCTION company_for_stripe_id(text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp  -- so nobody can swap in a table of their own
  AS $$ SELECT org_id FROM public.stripe_routes WHERE stripe_id = $1 $$;
REVOKE ALL ON FUNCTION company_for_stripe_id(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION company_for_stripe_id(text) TO stockroom_connector;

-- The plan a piece of background work was started on. If the company has a
-- lower plan when the next step runs, the work stops.
ALTER TABLE reports ADD COLUMN started_plan text NOT NULL DEFAULT 'free' CHECK (started_plan IN ('free', 'pro', 'team'));
ALTER TABLE imports ADD COLUMN started_plan text NOT NULL DEFAULT 'free' CHECK (started_plan IN ('free', 'pro', 'team'));
