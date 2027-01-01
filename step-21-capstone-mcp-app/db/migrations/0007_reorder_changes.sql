-- 0007: the first version has two reorder settings for each product, the level
-- and the delivery days (NOTES.md, decision 18). The safety stock comes later, so
-- its column from 0006 goes: an unused column would look like a working setting.
ALTER TABLE products DROP COLUMN safety_stock;

-- Who changed a product's reorder settings, when, and to what.
-- The audit log holds no figures, so it can't answer "what".
--
-- Each row holds the values as they became. What they were before is the row
-- before it, so no fact is stored twice. The settings in use stay in products.
CREATE TABLE reorder_changes (
  org_id        text          NOT NULL CHECK (org_id <> ''),
  change_id     bigint        GENERATED ALWAYS AS IDENTITY,
  product_id    bigint        NOT NULL,
  reorder_level numeric(12,3) NOT NULL CHECK (reorder_level >= 0),
  delivery_days integer       NOT NULL CHECK (delivery_days BETWEEN 0 AND 60),
  changed_by    text          NOT NULL CHECK (changed_by <> ''),
  changed_at    timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, change_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);
CREATE INDEX reorder_changes_product_idx ON reorder_changes (org_id, product_id, change_id);

-- The same policy as every other business table (0002): enabled and forced.
ALTER TABLE reorder_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE reorder_changes FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reorder_changes FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Append only. The time comes from the database, not from the Worker.
GRANT SELECT ON reorder_changes TO stockroom_connector;
GRANT INSERT (org_id, product_id, reorder_level, delivery_days, changed_by) ON reorder_changes TO stockroom_connector;
REVOKE TRUNCATE ON reorder_changes FROM PUBLIC, stockroom_connector, CURRENT_USER;
