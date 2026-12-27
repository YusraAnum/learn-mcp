-- 0012: bulk imports (step 12). A tool records an import here and puts its rows
-- on a queue; the queue consumer writes the orders later.
--
-- A queue may deliver a message twice, so "row 17 of import X" must be able to
-- become an order only once. orders.import_id and orders.import_row say which
-- row an order came from, and a unique index refuses a second one.
--
-- There are no "rows done" counters. The status is counted from the orders and
-- the failures themselves, so a message delivered twice can't count twice.

CREATE TABLE imports (
  org_id         text        NOT NULL CHECK (org_id <> ''),
  import_id      uuid        NOT NULL,
  created_by     text        NOT NULL CHECK (created_by <> ''),  -- the user's ID in the sign-in database
  file_hash      text        NOT NULL,  -- so the same file sent twice is noticed
  total_rows     integer     NOT NULL CHECK (total_rows > 0),
  refused_reason text        CHECK (length(refused_reason) <= 300),  -- set once: no more rows are written
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);
CREATE INDEX imports_newest_idx ON imports (org_id, created_at DESC);

-- One line per row that didn't become an order, with the reason.
CREATE TABLE import_failures (
  org_id     text    NOT NULL CHECK (org_id <> ''),
  import_id  uuid    NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 0),
  reason     text    NOT NULL CHECK (length(reason) <= 1000),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id)
);

-- NULL for every order that wasn't imported. NULLs never collide in a unique index.
ALTER TABLE orders
  ADD COLUMN import_id  uuid,
  ADD COLUMN import_row integer,
  ADD CHECK ((import_id IS NULL) = (import_row IS NULL)),
  ADD FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id);
CREATE UNIQUE INDEX orders_import_row_idx ON orders (org_id, import_id, import_row);

-- The same policy as every other business table (0006): enabled and forced.
ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON imports FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_failures FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_failures FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector may refuse an import, and change nothing else about it.
GRANT SELECT, INSERT ON imports, import_failures TO stockroom_connector;
GRANT UPDATE (refused_reason) ON imports TO stockroom_connector;
REVOKE TRUNCATE ON imports, import_failures FROM PUBLIC, stockroom_connector, CURRENT_USER;
