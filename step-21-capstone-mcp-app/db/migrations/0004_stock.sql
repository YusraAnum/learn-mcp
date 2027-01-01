-- 0004: the shop's products, suppliers, stock and orders.
--
-- The stock of a product is not a number in a column. It is the total of its
-- entries in stock_movements, which are only ever added (NOTES.md, decision 1).
-- So there is always a history, and nobody can quietly change the past.
--
-- Third normal form: each fact has one place. A product's name is only in
-- products, a supplier's phone only in suppliers, and the stock is worked out.
--
-- The company is part of every key and every foreign key, so a row can't point
-- at another company's product even if a query is wrong.
--
-- Quantities have three decimals, because some goods are sold by weight.

CREATE TABLE suppliers (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  supplier_id bigint      GENERATED ALWAYS AS IDENTITY,
  name        text        NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  phone       text        CHECK (length(phone) BETWEEN 1 AND 30),
  PRIMARY KEY (org_id, supplier_id)
);
CREATE UNIQUE INDEX suppliers_name_idx ON suppliers (org_id, lower(name));

CREATE TABLE products (
  org_id        text          NOT NULL CHECK (org_id <> ''),
  product_id    bigint        GENERATED ALWAYS AS IDENTITY,
  name          text          NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  unit          text          NOT NULL CHECK (length(unit) BETWEEN 1 AND 20),
  reorder_level numeric(12,3) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  supplier_id   bigint,       -- the usual supplier
  PRIMARY KEY (org_id, product_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id)
);
CREATE UNIQUE INDEX products_name_idx ON products (org_id, lower(name));
CREATE INDEX products_supplier_idx ON products (org_id, supplier_id);

-- order_number and request_number count from 1 in each company. A number shared
-- by all companies would tell one shop how busy the others are.
CREATE TABLE purchase_orders (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  order_number integer     NOT NULL CHECK (order_number > 0),
  supplier_id  bigint      NOT NULL,
  status       text        NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'rejected', 'received')),
  ordered_on   date        NOT NULL,
  expected_on  date,
  created_by   text        NOT NULL CHECK (created_by <> ''),
  decided_by   text,
  decided_at   timestamptz,
  received_on  date,
  PRIMARY KEY (org_id, order_number),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id),
  CHECK ((status = 'waiting') = (decided_by IS NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK ((status = 'received') = (received_on IS NOT NULL))
);

CREATE TABLE purchase_order_items (
  org_id       text          NOT NULL CHECK (org_id <> ''),
  order_number integer       NOT NULL,
  product_id   bigint        NOT NULL,
  quantity     numeric(12,3) NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_number, product_id),
  FOREIGN KEY (org_id, order_number) REFERENCES purchase_orders (org_id, order_number),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- What needs the manager's yes before it may change the stock. A rejected
-- request stays, as a record.
CREATE TABLE stock_requests (
  org_id         text          NOT NULL CHECK (org_id <> ''),
  request_number integer       NOT NULL CHECK (request_number > 0),
  product_id     bigint        NOT NULL,
  kind           text          NOT NULL CHECK (kind IN ('damaged', 'customer_return', 'supplier_return', 'count_difference')),
  quantity       numeric(12,3) NOT NULL,  -- the change, with its sign
  happened_on    date          NOT NULL,
  reason         text          NOT NULL CHECK (length(reason) BETWEEN 1 AND 300),
  status         text          NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by   text          NOT NULL CHECK (requested_by <> ''),
  requested_at   timestamptz   NOT NULL DEFAULT now(),
  decided_by     text,
  decided_at     timestamptz,
  PRIMARY KEY (org_id, request_number),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id),
  CHECK (CASE kind WHEN 'customer_return' THEN quantity > 0 WHEN 'count_difference' THEN quantity <> 0 ELSE quantity < 0 END),
  CHECK ((status = 'pending') = (decided_by IS NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL))
);

CREATE TABLE stock_movements (
  org_id         text          NOT NULL CHECK (org_id <> ''),
  movement_id    bigint        GENERATED ALWAYS AS IDENTITY,
  product_id     bigint        NOT NULL,
  kind           text          NOT NULL CHECK (kind IN ('received', 'sold', 'damaged', 'customer_return', 'supplier_return', 'count_difference')),
  quantity       numeric(12,3) NOT NULL,  -- plus when stock comes in, minus when it goes out
  happened_on    date          NOT NULL,
  reason         text          CHECK (length(reason) BETWEEN 1 AND 300),
  entered_by     text          NOT NULL CHECK (entered_by <> ''),
  entered_at     timestamptz   NOT NULL DEFAULT now(),
  order_number   integer,      -- the order that these goods came from
  request_number integer,      -- the request that the manager approved
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id),
  FOREIGN KEY (org_id, order_number) REFERENCES purchase_orders (org_id, order_number),
  FOREIGN KEY (org_id, request_number) REFERENCES stock_requests (org_id, request_number),
  CHECK (CASE WHEN kind IN ('received', 'customer_return') THEN quantity > 0 WHEN kind = 'count_difference' THEN quantity <> 0 ELSE quantity < 0 END)
);
CREATE INDEX stock_movements_product_idx ON stock_movements (org_id, product_id, happened_on);
-- One request can change the stock only once.
CREATE UNIQUE INDEX stock_movements_request_idx ON stock_movements (org_id, request_number) WHERE request_number IS NOT NULL;

-- The same policy as every other business table (0002): enabled and forced.
ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON suppliers FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON products FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_orders FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
ALTER TABLE purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_items FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_order_items FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
ALTER TABLE stock_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_requests FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stock_requests FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stock_movements FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- What the Worker may do. Nothing can be deleted, and a stock entry can't be
-- changed. Elsewhere only the columns that really change may be updated.
GRANT SELECT, INSERT ON suppliers, products, purchase_orders, purchase_order_items, stock_requests, stock_movements TO stockroom_connector;
GRANT UPDATE (phone) ON suppliers TO stockroom_connector;
GRANT UPDATE (unit, reorder_level, supplier_id) ON products TO stockroom_connector;
GRANT UPDATE (status, expected_on, decided_by, decided_at, received_on) ON purchase_orders TO stockroom_connector;
GRANT UPDATE (status, decided_by, decided_at) ON stock_requests TO stockroom_connector;
REVOKE TRUNCATE ON suppliers, products, purchase_orders, purchase_order_items, stock_requests, stock_movements FROM PUBLIC, stockroom_connector, CURRENT_USER;
