-- The three anomalies of the flat sales sheet (staging.flat_sales).
-- Not a migration: run these by hand (for example in Neon's SQL Editor) on your
-- dev branch. Every change happens inside a transaction that ends in ROLLBACK,
-- so the sheet is left exactly as migration 0001 loaded it.

-- 0. The sheet at a glance, and the rows that break 1NF (several products in one cell).
SELECT count(*) AS order_lines, count(DISTINCT order_number) AS orders,
       count(DISTINCT customer_name) AS customers, min(order_date) AS first_sale, max(order_date) AS last_sale
FROM staging.flat_sales;

SELECT row_no, order_number, customer_name, product_name, unit_price, quantity
FROM staging.flat_sales
WHERE product_name LIKE '%,%'
ORDER BY row_no;

-- 1. UPDATE ANOMALY: one fact (Green Leaf Café's email) is stored on many rows,
--    so changing it means changing every row. Miss one and the sheet disagrees with itself.
SELECT count(*) AS rows_holding_this_email
FROM staging.flat_sales
WHERE customer_name = 'Green Leaf Café';

BEGIN;
-- The customer emails a new address. Someone filters the sheet to the last
-- quarter's orders and fixes those rows only.
UPDATE staging.flat_sales
SET customer_email = 'accounts@greenleafcafe.example'
WHERE customer_name = 'Green Leaf Café' AND order_date >= date '2026-10-01';

-- Now one customer has two emails. Which one is right?
SELECT customer_name, customer_email, count(*) AS rows, min(order_date) AS from_date, max(order_date) AS to_date
FROM staging.flat_sales
WHERE customer_name = 'Green Leaf Café'
GROUP BY customer_name, customer_email
ORDER BY from_date;
ROLLBACK;

-- 2. INSERT ANOMALY: a new product can't be recorded until someone buys it,
--    because the only place a product exists is on a sale line.
BEGIN;
SAVEPOINT try_product;
-- Oat Milk 1L joins the catalog on 1 January 2027. No orders yet.
INSERT INTO staging.flat_sales (row_no, product_name, product_category, unit_price)
VALUES (100000, 'Oat Milk 1L', 'Dairy', '2.30');
-- ERROR: null value in column "order_number" ... violates not-null constraint
ROLLBACK TO SAVEPOINT try_product;

-- The usual workaround: invent an order and a customer to hold the product.
INSERT INTO staging.flat_sales
  (row_no, order_number, order_date, customer_name, product_name, product_category, unit_price, quantity)
VALUES (100000, 'NO-ORDER', date '2027-01-01', '(no customer)', 'Oat Milk 1L', 'Dairy', '2.30', '0');

-- The fake row now counts as an order and a customer in every report.
SELECT count(DISTINCT order_number) AS orders, count(DISTINCT customer_name) AS customers
FROM staging.flat_sales;
ROLLBACK;

-- 3. DELETE ANOMALY: deleting a sale also deletes the only copy of facts
--    about the customer who made it.
SELECT order_number, order_date, customer_name, customer_email, customer_city, product_name
FROM staging.flat_sales
WHERE customer_name = 'Sunrise Pharmacy Café';

BEGIN;
-- Sunrise Pharmacy Café cancels its only order, so its rows are deleted.
DELETE FROM staging.flat_sales
WHERE order_number = (SELECT order_number FROM staging.flat_sales WHERE customer_name = 'Sunrise Pharmacy Café' LIMIT 1);

-- The customer, its email and its city are gone with the order.
SELECT count(*) AS rows_left_for_sunrise,
       (SELECT count(DISTINCT customer_name) FROM staging.flat_sales) AS customers_left
FROM staging.flat_sales
WHERE customer_name = 'Sunrise Pharmacy Café';
ROLLBACK;
