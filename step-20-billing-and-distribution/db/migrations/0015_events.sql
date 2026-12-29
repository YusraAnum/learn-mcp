-- 0015: the outbox (step 15). An event is written here in the SAME transaction
-- as the change that caused it, and sent afterwards (src/events/). So an order
-- that is rolled back has no event, and a send that fails loses nothing: the
-- row is still here, with published_at empty.
--
-- It is also what list_recent_events and events/poll read, and where a webhook
-- that was down catches up from.

CREATE TABLE events (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  -- 1, 2, 3 ... per company, given out under a lock that is held until the
  -- commit. So a reader that has seen position 7 can never miss a later 6,
  -- which an ordinary sequence would allow.
  position     bigint      NOT NULL CHECK (position > 0),
  event_id     text        NOT NULL CHECK (event_id ~ '^evt_[0-9a-f]{32}$'),  -- random; receivers use it to ignore copies
  name         text        NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  event_key    text        NOT NULL CHECK (length(event_key) <= 200),  -- what happened, so it can be recorded only once
  data         jsonb       NOT NULL CHECK (jsonb_typeof(data) = 'object' AND length(data::text) <= 2000),
  caused_by    text        NOT NULL CHECK (caused_by <> ''),  -- the user's ID: the tenant envelope of this event
  request_id   uuid        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,  -- when it was put on the queue
  PRIMARY KEY (org_id, position),
  UNIQUE (org_id, event_id),
  UNIQUE (org_id, event_key)
);
CREATE INDEX events_unpublished_idx ON events (org_id, position) WHERE published_at IS NULL;

-- The same policy as every other business table (0006): enabled and forced.
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE events FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON events FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- What happened never changes: only whether it was sent.
GRANT SELECT, INSERT ON events TO stockroom_connector;
GRANT UPDATE (published_at) ON events TO stockroom_connector;
REVOKE TRUNCATE ON events FROM PUBLIC, stockroom_connector, CURRENT_USER;
