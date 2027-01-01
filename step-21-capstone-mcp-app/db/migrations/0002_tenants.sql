-- 0002: where each company's data lives.
--
-- tenants is the tenant router's map. No row means the normal case: the
-- shared tables, reached through the HYPERDRIVE binding. A row can move a
-- company to its own database by naming another Hyperdrive binding. No company
-- needs that yet, so this table starts empty. Only the owner may write it; the
-- connector can only read it, so no tool call can ever move a company.
--
-- Companies, members and roles themselves are sign-in data and live in D1
-- (Better Auth's organization plugin), not here.

CREATE TABLE tenants (
  org_id           text PRIMARY KEY CHECK (org_id <> ''),
  tier             text NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  -- The NAME of a Worker binding, never a connection string.
  database_binding text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- A shared company uses the shared binding, an enterprise company its own.
  CHECK ((tier = 'shared' AND database_binding = 'HYPERDRIVE')
      OR (tier = 'enterprise' AND database_binding ~ '^HYPERDRIVE_[A-Z0-9_]+$'))
);
-- "Dedicated" means one company: two can never be given the same database.
CREATE UNIQUE INDEX tenants_dedicated_database_idx ON tenants (database_binding) WHERE tier = 'enterprise';

-- The same policy on every business table: enabled, and forced so that it binds
-- the owner too. With no company set, org_id = NULL is never true: no rows.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT ON tenants TO stockroom_connector;
-- Row-level security doesn't apply to TRUNCATE, which empties a table for every
-- company at once. Nobody gets it, not even the owner who runs this file.
REVOKE TRUNCATE ON tenants FROM PUBLIC, stockroom_connector, CURRENT_USER;
