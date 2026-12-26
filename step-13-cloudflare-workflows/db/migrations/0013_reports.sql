-- 0013: yearly sales reports (step 13). A tool records a report here and starts
-- a Workflow with the same ID, which fills it in step by step.
--
-- The state lives here and not only in the Workflow, because Cloudflare forgets
-- a finished run after 3 days on the free plan, and because row-level security
-- is what stops one company from reading another's report.

CREATE TABLE reports (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  report_id    uuid        NOT NULL,  -- also the ID of the Workflow run
  created_by   text        NOT NULL CHECK (created_by <> ''),  -- the user's ID in the sign-in database
  year         integer     NOT NULL CHECK (year BETWEEN 1990 AND 2100),
  status       text        NOT NULL DEFAULT 'building'
               CHECK (status IN ('building', 'waiting', 'published', 'refused', 'expired', 'failed')),
  current_step text        NOT NULL DEFAULT 'Starting' CHECK (length(current_step) <= 100),
  summary      jsonb,      -- the report itself
  reason       text        CHECK (length(reason) <= 300),  -- why it was refused, expired or failed
  approved_by  text,       -- the admin whose approval published it
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  PRIMARY KEY (org_id, report_id),
  -- Nothing can be put up for approval, or published, without its numbers.
  CHECK (status NOT IN ('waiting', 'published') OR summary IS NOT NULL),
  CHECK (status <> 'published' OR approved_by IS NOT NULL)
);
CREATE INDEX reports_newest_idx ON reports (org_id, created_at DESC);
-- One unfinished report per company and year, so a repeated call starts nothing new.
CREATE UNIQUE INDEX reports_one_open_idx ON reports (org_id, year) WHERE status IN ('building', 'waiting');

-- The same policy as every other business table (0006): enabled and forced.
ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reports FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector may move a report along, but never change whose it is or its year.
GRANT SELECT, INSERT ON reports TO stockroom_connector;
GRANT UPDATE (status, current_step, summary, reason, approved_by, finished_at) ON reports TO stockroom_connector;
REVOKE TRUNCATE ON reports FROM PUBLIC, stockroom_connector, CURRENT_USER;
