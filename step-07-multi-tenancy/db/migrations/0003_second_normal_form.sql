-- 0003: SECOND NORMAL FORM (2NF).
--
-- The rule: the table is in 1NF, and in a table with a composite key every
-- other column depends on the WHOLE key, not on part of it.
--
-- staging.sales_1nf has the key (order_number, product_name). What breaks it:
-- - order_date, customer_name, customer_email, customer_city depend on
--   order_number alone: every line of an order repeats them.
-- - product_category depends on product_name alone: every sale of a product
--   repeats it.
-- - unit_price and quantity are fine: they depend on the whole key, because
--   they are this product's quantity and price on this order.
--
-- The fix: one table per part of the key. Orders by order_number, products by
-- product_name, and the lines, which keep the whole key.

CREATE TABLE staging.orders_2nf (
  order_number   text PRIMARY KEY,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL
);

-- list_price is new: the price the catalog charges today, a fact about the
-- product alone. The sheet only has sale prices, so we take the latest one.
CREATE TABLE staging.products_2nf (
  product_name     text          PRIMARY KEY,
  product_category text          NOT NULL,
  list_price       numeric(10,2) NOT NULL
);

CREATE TABLE staging.order_lines_2nf (
  order_number text          NOT NULL REFERENCES staging.orders_2nf (order_number),
  product_name text          NOT NULL REFERENCES staging.products_2nf (product_name),
  unit_price   numeric(10,2) NOT NULL,
  quantity     integer       NOT NULL,
  PRIMARY KEY (order_number, product_name)
);

-- DISTINCT keeps one row per order. If the sheet disagreed with itself (two
-- dates or two emails for one order, the update anomaly), there would be two
-- rows for one order_number and the PRIMARY KEY would stop the migration.
INSERT INTO staging.orders_2nf (order_number, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT order_number, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- The same guard for products: one category per product, or the key fails.
INSERT INTO staging.products_2nf (product_name, product_category, list_price)
SELECT p.product_name, p.product_category,
       (SELECT s.unit_price FROM staging.sales_1nf AS s
        WHERE s.product_name = p.product_name
        ORDER BY s.order_date DESC, s.order_number DESC
        LIMIT 1)
FROM (SELECT DISTINCT product_name, product_category FROM staging.sales_1nf) AS p;

INSERT INTO staging.order_lines_2nf (order_number, product_name, unit_price, quantity)
SELECT order_number, product_name, unit_price, quantity
FROM staging.sales_1nf;
