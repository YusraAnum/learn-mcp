-- 0001: the connector role, the only role the Worker connects as.
--
-- Two roles, two jobs (book lesson 19.8):
-- - The OWNER (neondb_owner on Neon, the role that runs these migrations)
--   creates and changes the schema. It runs migrations and seeds, and never
--   serves a tool call.
-- - The CONNECTOR (stockroom_connector) is what Hyperdrive logs in as. It can
--   do only what each later migration grants it, table by table. It can't change
--   the schema or truncate, and it can't skip row-level security.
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

-- Reach the tables: USAGE on the schema, no CREATE (so no schema changes).
GRANT USAGE ON SCHEMA public TO stockroom_connector;
