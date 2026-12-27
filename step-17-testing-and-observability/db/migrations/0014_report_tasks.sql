-- 0014: reports as MCP tasks (step 14).
--
-- 1. A report covers any range of dates, not only a calendar year.
-- 2. Before a report of more than a year is built, the person who started it is
--    asked to confirm: it is "confirming" until they answer.
-- 3. A report can be cancelled.

ALTER TABLE reports
  ADD COLUMN from_date       date,
  ADD COLUMN to_date         date,  -- the last day it covers
  ADD COLUMN orders_in_range integer CHECK (orders_in_range >= 0),  -- known once the run has counted them
  ADD COLUMN updated_at      timestamptz NOT NULL DEFAULT now();

-- FORCE makes the owner obey the policy too, and with no company set the owner
-- would see no rows. Lifted for this one statement, inside this transaction.
ALTER TABLE reports NO FORCE ROW LEVEL SECURITY;
UPDATE reports SET from_date = make_date(year, 1, 1), to_date = make_date(year, 12, 31), updated_at = coalesce(finished_at, created_at);
ALTER TABLE reports FORCE ROW LEVEL SECURITY;

-- The dates say everything the year did. Dropping it also drops its index.
ALTER TABLE reports
  ALTER COLUMN from_date SET NOT NULL,
  ALTER COLUMN to_date   SET NOT NULL,
  ADD CONSTRAINT reports_range_check CHECK (from_date <= to_date AND from_date >= '1990-01-01' AND to_date <= '2100-12-31'),
  DROP COLUMN year,
  DROP CONSTRAINT reports_status_check,
  ADD CONSTRAINT reports_status_check CHECK (status IN ('building', 'confirming', 'waiting', 'published', 'refused', 'expired', 'failed', 'cancelled'));

-- One unfinished report per company and range.
CREATE UNIQUE INDEX reports_one_open_idx ON reports (org_id, from_date, to_date) WHERE status IN ('building', 'confirming', 'waiting');

-- Still not the range: the connector can't change what a report covers.
GRANT UPDATE (orders_in_range, updated_at) ON reports TO stockroom_connector;
