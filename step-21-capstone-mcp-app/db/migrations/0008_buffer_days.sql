-- 0008: how many spare days of stock a shop wants in every order (NOTES.md,
-- decision 19). One number for the whole shop, so there is little to set.
--
-- The newest row is the setting in use, and the older rows are its history. A
-- shop without a row uses the default, DEFAULT_BUFFER_DAYS in src/tools/shop-settings.ts.
CREATE TABLE buffer_changes (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  change_id   bigint      GENERATED ALWAYS AS IDENTITY,
  buffer_days integer     NOT NULL CHECK (buffer_days BETWEEN 0 AND 30),
  changed_by  text        NOT NULL CHECK (changed_by <> ''),
  changed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, change_id)
);

-- The same policy as every other business table (0002): enabled and forced.
ALTER TABLE buffer_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE buffer_changes FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON buffer_changes FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Append only. The time comes from the database, not from the Worker.
GRANT SELECT ON buffer_changes TO stockroom_connector;
GRANT INSERT (org_id, buffer_days, changed_by) ON buffer_changes TO stockroom_connector;
REVOKE TRUNCATE ON buffer_changes FROM PUBLIC, stockroom_connector, CURRENT_USER;
