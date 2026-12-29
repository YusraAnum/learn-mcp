-- 0001: the flat sales spreadsheet, loaded as it was exported.
--
-- Stockroom's demo customer is a small distributor that supplies cafés, bakeries
-- and shops. Until now it kept its sales in one spreadsheet: one row per order
-- line, with the customer's name, email and city and the product's name,
-- category and price typed again on every row. This migration loads a year of
-- that sheet (2026) into a staging schema, unchanged, so later migrations can
-- normalize it and the anomalies of the flat design can be shown with queries.
--
-- Why the data is generated, not random: a migration must build the same
-- database every time it runs (your dev branch, step-05, the test Postgres).
-- random() would give each database different sales, so every "random" choice
-- below is plain arithmetic on the order number instead.

CREATE SCHEMA staging;

-- Like a spreadsheet, the table has almost no rules. Only the columns every
-- sale line always has are NOT NULL. The product and price columns are text,
-- because a few rows were typed with several products in one cell
-- ("Paper Cups 12oz (100), Napkins (500)") and a number column can't hold that.
CREATE TABLE staging.flat_sales (
  row_no           integer PRIMARY KEY,  -- the spreadsheet's row number
  order_number     text    NOT NULL,     -- e.g. SO-2026-0042; one order has several rows
  order_date       date    NOT NULL,
  customer_name    text    NOT NULL,
  customer_email   text,
  customer_city    text,
  product_name     text    NOT NULL,
  product_category text,
  unit_price       text,                 -- USD, the price on the day of the sale
  quantity         text
);

COMMENT ON TABLE staging.flat_sales IS
  'The distributor''s 2026 sales spreadsheet, one row per order line, loaded unchanged. Not normalized on purpose: later migrations build the 3NF tables from it.';

INSERT INTO staging.flat_sales
  (row_no, order_number, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
WITH
customers (customer_id, name, email, city) AS (
  VALUES
    (1,  'Green Leaf Café',        'orders@greenleafcafe.example',    'Lahore'),
    (2,  'Chai Corner',            'accounts@chaicorner.example',     'Karachi'),
    (3,  'Bean There Coffee',      'hello@beanthere.example',         'Islamabad'),
    (4,  'Al-Noor Bakery',         'purchasing@alnoorbakery.example', 'Lahore'),
    (5,  'Daily Fresh Mart',       'buyer@dailyfreshmart.example',    'Karachi'),
    (6,  'Mocha House',            'orders@mochahouse.example',       'Rawalpindi'),
    (7,  'The Breakfast Club',     'kitchen@breakfastclub.example',   'Islamabad'),
    (8,  'Saffron Kitchen',        'supply@saffronkitchen.example',   'Multan'),
    (9,  'Corner Shop Faisalabad', 'owner@cornershopfsd.example',     'Faisalabad'),
    (10, 'Brew & Bite',            'orders@brewandbite.example',      'Lahore'),
    (11, 'Hilltop Guest House',    'manager@hilltopgh.example',       'Murree'),
    (12, 'Campus Canteen',         'canteen@campuscanteen.example',   'Peshawar'),
    -- Ordered once, so the sheet holds its details on one row only.
    (13, 'Sunrise Pharmacy Café',  'cafe@sunrisepharmacy.example',    'Quetta')
),
-- july_price: two suppliers raised prices on 1 July 2026, so the same product
-- sells at two prices during the year. That is history, not a mistake.
products (product_id, name, category, price, july_price) AS (
  VALUES
    (1,  'Arabica Coffee Beans 1kg',  'Coffee',    18.50::numeric, 20.00::numeric),
    (2,  'Espresso Blend 1kg',        'Coffee',    16.00, NULL),
    (3,  'Green Tea 100 bags',        'Tea',        4.20, NULL),
    (4,  'Black Tea 500g',            'Tea',        3.80, 4.10),
    (5,  'Whole Milk 1L (12-pack)',   'Dairy',      9.60, NULL),
    (6,  'Unsalted Butter 500g',      'Dairy',      3.40, NULL),
    (7,  'Paper Cups 12oz (100)',     'Packaging',  6.75, NULL),
    (8,  'Takeaway Lids 12oz (100)',  'Packaging',  3.25, NULL),
    (9,  'Brown Sugar 1kg',           'Baking',     1.90, NULL),
    (10, 'All-Purpose Flour 10kg',    'Baking',     7.50, NULL),
    (11, 'Vanilla Syrup 750ml',       'Syrups',     8.90, NULL),
    (12, 'Caramel Syrup 750ml',       'Syrups',     8.90, NULL),
    (13, 'Napkins (500)',             'Packaging',  2.60, NULL),
    (14, 'Cocoa Powder 500g',         'Baking',     5.40, NULL),
    (15, 'Hot Chocolate Mix 1kg',     'Drinks',    11.00, NULL),
    (16, 'Bottled Water 500ml (24)',  'Drinks',     4.80, NULL)
),
-- Open Monday to Saturday. One order a day, a second on every third day of
-- the year, and two a day in November and December (the busy season).
orders AS (
  SELECT row_number() OVER (ORDER BY d, k) AS order_no, d::date AS order_date
  FROM generate_series(date '2026-01-01', date '2026-12-31', interval '1 day') AS d
  CROSS JOIN generate_series(1, 2) AS k
  WHERE extract(isodow FROM d) <> 7
    AND (k = 1 OR extract(doy FROM d)::int % 3 = 0 OR extract(month FROM d) IN (11, 12))
),
-- Each order goes to one of the twelve regular customers (order 50 is the
-- one-off customer) and has one to four lines.
order_heads AS (
  SELECT order_no, order_date,
         CASE WHEN order_no = 50 THEN 13 ELSE 1 + (order_no * 7 + order_no / 12) % 12 END AS customer_id,
         1 + (order_no * 5) % 4 AS line_count
  FROM orders
),
-- Different products on each line of an order (5 * j steps through all 16).
lines AS (
  SELECT o.order_no, o.order_date, o.customer_id, o.line_count, j AS line_no,
         1 + (o.order_no * 3 + j * 5) % 16 AS product_id,
         1 + (o.order_no + j * 7) % 6      AS quantity
  FROM order_heads AS o
  CROSS JOIN LATERAL generate_series(1, o.line_count) AS j
),
priced AS (
  SELECT l.order_no, l.line_no, l.line_count, l.order_date, l.quantity,
         c.name AS customer_name, c.email AS customer_email, c.city AS customer_city,
         p.name AS product_name, p.category AS product_category,
         CASE WHEN l.order_date >= date '2026-07-01' AND p.july_price IS NOT NULL
              THEN p.july_price ELSE p.price END AS unit_price,
         -- A few multi-line orders were typed into one row instead of several.
         (l.order_no % 97 = 0 AND l.line_count > 1) AS typed_in_one_cell
  FROM lines AS l
  JOIN customers AS c USING (customer_id)
  JOIN products  AS p USING (product_id)
),
sheet AS (
  SELECT order_no, line_no, order_date, customer_name, customer_email, customer_city,
         product_name, product_category, unit_price::text AS unit_price, quantity::text AS quantity
  FROM priced
  WHERE NOT typed_in_one_cell
  UNION ALL
  -- The repeating group: several products, categories, prices and quantities
  -- in one cell each, listed in the same order.
  SELECT order_no, 1, order_date, customer_name, customer_email, customer_city,
         string_agg(product_name,      ', ' ORDER BY line_no),
         string_agg(product_category,  ', ' ORDER BY line_no),
         string_agg(unit_price::text,  ', ' ORDER BY line_no),
         string_agg(quantity::text,    ', ' ORDER BY line_no)
  FROM priced
  WHERE typed_in_one_cell
  GROUP BY order_no, order_date, customer_name, customer_email, customer_city
)
SELECT row_number() OVER (ORDER BY order_no, line_no)::int,
       'SO-2026-' || lpad(order_no::text, 4, '0'),
       order_date, customer_name, customer_email, customer_city,
       product_name, product_category, unit_price, quantity
FROM sheet;
