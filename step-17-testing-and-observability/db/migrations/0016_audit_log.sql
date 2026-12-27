-- 0016: the audit log (step 16). One line for every tool call and every piece of
-- background work: who, what, when, and how it ended. Never what was asked or
-- answered, so it holds no names, emails or figures.
--
-- The Worker can add lines and read them. It can't change or delete one: a
-- bug, or someone who got the Worker's password, can't clean up after itself.

CREATE TABLE audit_log (
  org_id     text        NOT NULL CHECK (org_id <> ''),
  entry_id   bigint      GENERATED ALWAYS AS IDENTITY,
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id    text        NOT NULL CHECK (user_id <> '' AND length(user_id) <= 64),
  request_id uuid        NOT NULL,  -- the same ID as in the Worker's logs
  action     text        NOT NULL CHECK (action ~ '^[a-z_.]{1,64}$'),
  outcome    text        NOT NULL CHECK (outcome IN ('ok', 'asked', 'refused', 'forbidden', 'no_scope', 'limited', 'failed')),
  PRIMARY KEY (org_id, entry_id)
);

-- The same policy as every other business table (0006): enabled and forced.
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Append only. The time comes from the database, not from the Worker.
GRANT SELECT ON audit_log TO stockroom_connector;
GRANT INSERT (org_id, user_id, request_id, action, outcome) ON audit_log TO stockroom_connector;
REVOKE TRUNCATE ON audit_log FROM PUBLIC, stockroom_connector, CURRENT_USER;
