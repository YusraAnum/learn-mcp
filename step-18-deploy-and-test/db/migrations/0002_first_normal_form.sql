-- 0002: FIRST NORMAL FORM (1NF).
--
-- The rule: every cell holds one value, there are no repeating groups, and
-- every row can be told apart by a key made of real data.
--
-- What breaks it in staging.flat_sales:
-- - product_name, product_category, unit_price and quantity: three rows hold
--   a list in each cell ("Brown Sugar 1kg, Cocoa Powder 500g" with prices
--   "1.90, 5.40" and quantities "3, 4"). You can't sum, join or filter those.
-- - unit_price and quantity are text only because of those lists.
-- - The only key is row_no, the spreadsheet's row number, which says nothing
--   about the sale. Nothing stops the same product appearing twice on an order.
--
-- The fix: one row per product per order, each cell one value of the right
-- type, and the key (order_number, product_name): an order lists a product once.

CREATE TABLE staging.sales_1nf (
  order_number     text          NOT NULL,
  product_name     text          NOT NULL,
  order_date       date          NOT NULL,
  customer_name    text          NOT NULL,
  customer_email   text          NOT NULL,
  customer_city    text          NOT NULL,
  product_category text          NOT NULL,
  unit_price       numeric(10,2) NOT NULL,
  quantity         integer       NOT NULL,
  PRIMARY KEY (order_number, product_name)
);

-- unnest() with several arrays walks them side by side, so the first product
-- pairs with the first category, price and quantity, and so on. If a cell had
-- fewer items than its neighbours, unnest pads with NULL and the NOT NULL
-- columns above stop the migration instead of loading a broken row.
INSERT INTO staging.sales_1nf
  (order_number, product_name, order_date, customer_name, customer_email, customer_city,
   product_category, unit_price, quantity)
SELECT f.order_number, trim(item.product), f.order_date, f.customer_name, f.customer_email, f.customer_city,
       trim(item.category), trim(item.price)::numeric(10,2), trim(item.qty)::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, ','),
  string_to_array(f.product_category, ','),
  string_to_array(f.unit_price, ','),
  string_to_array(f.quantity, ',')
) AS item(product, category, price, qty);

-- Check that splitting lost nothing: one 1NF row for every product named in the sheet.
DO $$
DECLARE
  named_in_sheet integer;
  rows_in_1nf    integer;
BEGIN
  SELECT sum(cardinality(string_to_array(product_name, ','))) INTO named_in_sheet FROM staging.flat_sales;
  SELECT count(*) INTO rows_in_1nf FROM staging.sales_1nf;
  IF named_in_sheet <> rows_in_1nf THEN
    RAISE EXCEPTION '1NF split: the sheet names % products but sales_1nf has % rows', named_in_sheet, rows_in_1nf;
  END IF;
END $$;
