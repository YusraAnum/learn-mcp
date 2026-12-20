# Step 05 notes: Relational Databases

Live server: https://learn-mcp-step-05.<your-subdomain>.workers.dev/mcp   (fill in after you deploy)
Route: Semester edition / On my own / FDE Hackathon   (keep one)
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

<in your own words: what this step added to the server>

```powershell
npm run db:migrate:status   # which migrations ran on the branch in .env
npm run db:migrate          # apply new files in db/migrations/
npm run db:seed -- <orgId>  # copy the demo company's data into my company
npm test                    # needs Docker Desktop running
```

## My decisions

<the choices you made, including anything Claude proposed that you changed, refused or fixed, and why>

## The flat sales sheet and its anomalies

Migration `0001_staging_flat_sales.sql` loads `staging.flat_sales`: the 2026 sales of a small café-supply distributor, one row per order line (1,124 rows, 452 orders, 13 customers), with the customer's name, email and city and the product's name, category and price repeated on every row. Three rows hold several products in one cell. The queries are in `db/queries/flat_sales_anomalies.sql`; every change runs in a transaction that is rolled back.

| Anomaly | What happened on my dev branch |
| --- | --- |
| Update | Green Leaf Café's email sits on 92 rows. Changing it on only the 30 rows from October left the customer with two emails. |
| Insert | A new product (Oat Milk 1L) can't be added until someone buys it: `null value in column "order_number" violates not-null constraint`. A fake order to hold it makes 453 orders and 14 customers. |
| Delete | Deleting Sunrise Pharmacy Café's only order (3 rows) deleted the only record of its email and city. |

## Normalization walkthrough

Each normal form is one migration, so every database built from `db/migrations/` goes through the same steps. Each migration checks its own work and stops (rolling back) if a row was lost.

### 1NF: one value per cell (`0002_first_normal_form.sql`)

**Rule:** every cell holds one value, there are no repeating groups, and a key made of real data identifies every row.

**What breaks it in `staging.flat_sales`:**
- `product_name`, `product_category`, `unit_price` and `quantity` hold lists in three rows, for example `'Brown Sugar 1kg, Cocoa Powder 500g'` with prices `'1.90, 5.40'` and quantities `'3, 4'`.
- `unit_price` and `quantity` are text only because of those lists, so they can't be summed.
- The only key is `row_no`, the spreadsheet's row number, which says nothing about the sale.

**Fix:** `staging.sales_1nf` has one row per product per order, typed columns (`numeric(10,2)`, `integer`) and the key `(order_number, product_name)`. `unnest()` splits the four lists side by side. The three list rows become 9 lines, so the table has 1,130 rows instead of 1,124.

### 2NF: every column depends on the whole key (`0003_second_normal_form.sql`)

**Rule:** in 1NF, and with a composite key, every other column depends on the *whole* key, not on part of it.

**What breaks it in `staging.sales_1nf`** (key `(order_number, product_name)`):
- `order_date`, `customer_name`, `customer_email` and `customer_city` depend on `order_number` alone.
- `product_category` depends on `product_name` alone.
- `unit_price` and `quantity` are fine: they belong to this product on this order.

**Fix:** split by the part of the key each column depends on:
- `staging.orders_2nf`, key `order_number`
- `staging.products_2nf`, key `product_name`, with a new `list_price`: today's catalog price, taken from each product's latest sale
- `staging.order_lines_2nf`, key `(order_number, product_name)`

`SELECT DISTINCT` builds the orders and products. If the sheet had disagreed with itself (an update anomaly), one order would come out as two rows and the primary key would stop the migration.

### 3NF: no column depends on another non-key column (`0004_third_normal_form.sql`)

**Rule:** in 2NF, and no non-key column depends on another non-key column. Each fact is stored once, in the table it describes.

**What breaks it:**
- `staging.orders_2nf`: `customer_email` and `customer_city` depend on the customer, not on the order (`order_number → customer → email, city`). That is a transitive dependency, so customers get their own table and an order points at one.
- `staging.products_2nf`: `product_category` is a name typed on every product. Strictly, 3NF only requires its own table once a category has facts of its own, but a category is a thing in its own right (renamed once, listed with no products yet), so it gets one too.

**Fix:** the five tables the server will use, in the `public` schema: `customers`, `categories`, `products`, `orders` and `order_items`. The sheet is loaded into the demo company, `org_id = 'demo'`.

### The copy kept on purpose: `order_items.unit_price`

`order_items.unit_price` looks like a repeat of `products.list_price`, but it is a different fact. `list_price` is what the product costs **today**, and `unit_price` is what this customer paid **on this order**. Arabica Coffee Beans went from 18.50 to 20.00 on 1 July 2026. If order lines looked their price up in `products`, every invoice and revenue figure from January to June would change the moment the catalog changed. A test checks that the order lines keep both prices while the catalog shows 20.00.

### The company in every key (book lesson 19.7)

- Every table has `org_id` (the Better Auth organization from step 4), and every primary key starts with it, for example `PRIMARY KEY (org_id, order_id)`.
- Every foreign key includes it: `FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)`. An order in company A that points at company B's customer has no matching row, so Postgres refuses it with error 23503. A test proves it.
- Unique rules are per company: `UNIQUE (org_id, email)`, so two companies can share a customer email, but one company can't have it twice.
- `org_id` has no foreign key of its own, because companies live in D1, a different database. The server checks the company on every request instead.

**Other constraints:** `NOT NULL` on every column. `CHECK` rules for a non-empty `org_id` and names, a lowercase email containing `@`, `quantity > 0`, and prices `>= 0`. `UNIQUE` rules for order numbers, product names, category names and customer emails within a company. Deleting an order deletes its lines (`ON DELETE CASCADE`). Deleting a customer or product that has orders is refused, which is exactly the delete anomaly the flat sheet couldn't prevent.

**Check:** on my dev branch the demo company has 13 customers, 7 categories, 16 products, 452 orders and 1,130 order lines, with revenue of 30,516.40, the same as the 1NF sheet.

### ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "has"
    products   ||--o{ order_items : "appears on"

    categories {
        text   org_id PK
        bigint category_id PK
        text   name "UNIQUE per org"
    }
    customers {
        text   org_id PK
        bigint customer_id PK
        text   name
        text   email "UNIQUE per org"
        text   city
    }
    products {
        text    org_id PK, FK
        bigint  product_id PK
        bigint  category_id FK
        text    name "UNIQUE per org"
        numeric list_price "today's price"
    }
    orders {
        text   org_id PK, FK
        bigint order_id PK
        text   order_number "UNIQUE per org"
        bigint customer_id FK
        date   order_date
    }
    order_items {
        text    org_id PK, FK
        bigint  order_id PK, FK
        bigint  product_id PK, FK
        integer quantity "CHECK > 0"
        numeric unit_price "price paid, copy on purpose"
    }
```

### Seeding my own company

`scripts/seed-my-company.ts` copies the demo company's rows into my company in one transaction, keeping the same IDs. That is safe because the company is part of every key. Running it again adds nothing. It needs my organization ID from the D1 sign-in database, which exists only after I sign in to the step 5 server once.

## The read-only sales tools

| Tool | Input | What it returns |
| --- | --- | --- |
| `describe_schema` | optional `table` (one of the five tables or `flat_sales`) | Purpose, columns, primary key, foreign keys, unique and check constraints, read from Postgres's catalog, plus my company's row counts |
| `answer_business_question` | `question` (enum), optional `from` / `to` dates, `limit` 1 to 20 | One of ten fixed queries: `monthly_revenue`, `top_products`, `top_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `price_changes`, `inactive_customers`, `sales_by_weekday`, `slow_movers` |
| `compare_designs` | `question` (enum of five revenue questions) | The same question on `staging.flat_sales` and my company's normalized tables, the rows that differ and why, and the anomalies the flat design allows |

How they stay safe:
- **No SQL from the model.** Every query is written in `src/tools/`. The model picks a name from an enum, and dates and limits travel as parameters (`$2`, `$3`, `$4`), never as SQL text.
- **Scoped to my company.** `$1` is always the company from the verified token. No tool takes a company ID. Every join repeats `org_id`, and every query runs in a `READ ONLY` transaction, so even a bug can't write.
- **Shared sample sheet.** `compare_designs` reads `staging.flat_sales`, which is the same sample sheet for every company and holds no company's data. Its normalized side is always the caller's own company.
- **Proof.** `test/sales-tools.test.ts` signs up two users, seeds only Alice's company, and checks that Bob gets empty answers to all ten questions and a zero row count. It also checks that a question outside the enum and a backwards date range are refused.

Example from `compare_designs` (`top_products`): 9 products match and 10 rows differ. Seven products are undercounted by the flat sheet (for example, Arabica beans show 4,906.00 in the flat sheet against 4,998.50 normalized), and three "products" exist only in the flat sheet, because they are cells listing several products.

## Practice

Practice:

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
