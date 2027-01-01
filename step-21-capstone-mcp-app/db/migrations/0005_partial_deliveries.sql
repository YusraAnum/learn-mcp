-- 0005: an order can arrive in parts (NOTES.md, decision 12).
--
-- approved -> partially_received -> received, when everything has come.
-- closed: the manager cancelled what was still to come.
--
-- How much came isn't stored here: it is the total of the order's entries in
-- stock_movements. What is still to come is the ordered quantity minus that.
ALTER TABLE purchase_orders DROP CONSTRAINT purchase_orders_status_check;
ALTER TABLE purchase_orders
  ADD COLUMN closed_by text,
  ADD COLUMN closed_at timestamptz,
  ADD CONSTRAINT purchase_orders_status_check CHECK (status IN ('waiting', 'approved', 'rejected', 'partially_received', 'received', 'closed')),
  ADD CONSTRAINT purchase_orders_closed_check CHECK ((status = 'closed') = (closed_by IS NOT NULL) AND (closed_by IS NULL) = (closed_at IS NULL));
CREATE INDEX stock_movements_order_idx ON stock_movements (org_id, order_number) WHERE order_number IS NOT NULL;
GRANT UPDATE (closed_by, closed_at) ON purchase_orders TO stockroom_connector;
