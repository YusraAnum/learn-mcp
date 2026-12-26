-- 0005: the connector role, the only role the Worker connects as.
--
-- Two roles, two jobs (book lesson 19.8):
-- - The OWNER (neondb_owner on Neon, the role that runs these migrations)
--   creates and changes the schema. It runs migrations and seeds, and never
--   serves a tool call.
-- - The CONNECTOR (stockroom_connector) is what Hyperdrive logs in as. It can
--   read the business tables and add orders, and nothing else: it can't change
--   the schema, update, delete or truncate, and it can't skip row-level security.
--
-- Why it is made here in SQL and not in the Neon console: a role made in the
-- console or API joins neon_superuser and gets BYPASSRLS, which skips every
-- row-level security policy. A role made with CREATE ROLE gets only what it is
-- granted. test/roles.test.ts fails if rolbypassrls is ever true for it.
--
-- No password here: this file is committed. The role can log in only after
-- you set a password with npm run db:connector-password, which prints it in
-- your own terminal and nowhere else.

DO $$
BEGIN
  -- Roles belong to the whole Postgres instance (on Neon, to the branch), and a
  -- branch made from another copies its roles, so the role may already exist.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector LOGIN
      NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  ELSIF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector'
                AND (rolsuper OR rolbypassrls OR rolreplication OR rolcreatedb OR rolcreaterole)) THEN
    -- Postgres only lets a role that has a power take it away from another,
    -- so instead of trying, stop: someone made this role by hand (in the
    -- console?). Drop it and run the migrations again.
    RAISE EXCEPTION 'stockroom_connector exists with more powers than it should have. Drop it and migrate again.';
  END IF;
END $$;

-- Reach the tables: USAGE on the schemas, no CREATE (so no schema changes).
GRANT USAGE ON SCHEMA public TO stockroom_connector;
GRANT USAGE ON SCHEMA staging TO stockroom_connector;

-- Read every business table; add orders and their lines (create_order).
-- No UPDATE, DELETE or TRUNCATE. Identity columns need no sequence grant.
GRANT SELECT ON customers, categories, products, orders, order_items TO stockroom_connector;
GRANT INSERT ON orders, order_items TO stockroom_connector;

-- compare_designs reads Stockroom's shared sample sheet. It has no org_id and
-- holds no company's data, so read access is all the connector gets, and only
-- to this one staging table.
GRANT SELECT ON staging.flat_sales TO stockroom_connector;

-- Row-level security doesn't apply to TRUNCATE, which empties a table for
-- every company at once (book lesson 19.10). Nobody gets it, not even the
-- owner: REVOKE from the role running this migration. (A superuser still can,
-- which is why the Worker never connects as one.)
REVOKE TRUNCATE ON customers, categories, products, orders, order_items FROM PUBLIC, stockroom_connector, CURRENT_USER;
