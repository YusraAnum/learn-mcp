-- 0009: the inbox of alerts (NOTES.md, decision 21). An alert stays here until
-- the manager has read it, and after that as a record.
--
-- An alert is open from the moment something needs attention until it no longer
-- does (cleared_at): the stock is above its reorder level again, the order has
-- come, the request was decided. While it is open, no second one is made.
CREATE TABLE alerts (
  org_id         text        NOT NULL CHECK (org_id <> ''),
  alert_number   integer     NOT NULL CHECK (alert_number > 0),  -- counts from 1 in each company
  kind           text        NOT NULL CHECK (kind IN ('stock_low', 'order_waiting', 'order_late', 'request_waiting')),
  product_id     bigint,
  order_number   integer,
  request_number integer,
  raised_at      timestamptz NOT NULL DEFAULT now(),
  cleared_at     timestamptz,
  read_at        timestamptz,
  read_by        text,
  PRIMARY KEY (org_id, alert_number),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id),
  FOREIGN KEY (org_id, order_number) REFERENCES purchase_orders (org_id, order_number),
  FOREIGN KEY (org_id, request_number) REFERENCES stock_requests (org_id, request_number),
  -- Each alert is about exactly one thing, of the right sort.
  CHECK ((kind = 'stock_low') = (product_id IS NOT NULL)),
  CHECK ((kind IN ('order_waiting', 'order_late')) = (order_number IS NOT NULL)),
  CHECK ((kind = 'request_waiting') = (request_number IS NOT NULL)),
  CHECK ((read_at IS NULL) = (read_by IS NULL))
);
-- The two promises of decision 21, kept by the database too: one open alert for
-- each thing, and one unread alert for each thing.
CREATE UNIQUE INDEX alerts_open_idx   ON alerts (org_id, kind, coalesce(product_id, order_number, request_number)) WHERE cleared_at IS NULL;
CREATE UNIQUE INDEX alerts_unread_idx ON alerts (org_id, kind, coalesce(product_id, order_number, request_number)) WHERE read_at IS NULL;

-- The same policy as every other business table (0002): enabled and forced.
ALTER TABLE alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE alerts FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alerts FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- What an alert is about never changes, and none can be deleted.
GRANT SELECT ON alerts TO stockroom_connector;
GRANT INSERT (org_id, alert_number, kind, product_id, order_number, request_number) ON alerts TO stockroom_connector;
GRANT UPDATE (raised_at, cleared_at, read_at, read_by) ON alerts TO stockroom_connector;
REVOKE TRUNCATE ON alerts FROM PUBLIC, stockroom_connector, CURRENT_USER;
