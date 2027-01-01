-- 0006: what the suggested order quantity needs (NOTES.md, decision 15).
--
-- set_reorder_level already asks for these two numbers, but kept only the
-- result. null: nobody has told the app yet, which is not the same as 0.
ALTER TABLE products
  ADD COLUMN delivery_days integer       CHECK (delivery_days BETWEEN 0 AND 60),
  ADD COLUMN safety_stock  numeric(12,3) CHECK (safety_stock >= 0);
GRANT UPDATE (delivery_days, safety_stock) ON products TO stockroom_connector;
