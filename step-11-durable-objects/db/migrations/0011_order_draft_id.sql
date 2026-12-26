-- 0011: which draft an order came from (step 11). Drafts live in a Durable
-- Object, not here. This column only makes submitting one safe to repeat: if
-- the answer to submit_draft is lost and it is called again, the order is
-- found by its draft_id instead of being saved twice.
--
-- NULL for orders that never were a draft (create_order, the sample data).
-- NULLs never collide in a unique index, so those are unaffected.
-- The row-level security policy and the connector's grants on orders already
-- cover a new column.

ALTER TABLE orders ADD COLUMN draft_id uuid;
CREATE UNIQUE INDEX orders_draft_idx ON orders (org_id, draft_id);
