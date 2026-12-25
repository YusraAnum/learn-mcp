-- 0007: where each company's data lives, and each company's own settings.
--
-- tenants is the tenant router's map. No row means the normal case: the
-- shared tables, reached through the HYPERDRIVE binding. A row can move a
-- company to its own database by naming another Hyperdrive binding. Only the
-- owner writes it (npm run db:place-company); the connector can only read it,
-- so no tool call can ever move a company.
-- The router reads this table in the SHARED database only. The same migration
-- runs on every tenant database, so the copy in a dedicated one stays empty.
--
-- company_settings is one row per company, in that company's own database.
-- A missing row means "the defaults", which live in src/tools/settings.ts.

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

CREATE TABLE company_settings (
  org_id                  text          PRIMARY KEY CHECK (org_id <> ''),
  currency                text          NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month integer       NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(12,2) NOT NULL CHECK (sales_threshold >= 0),
  updated_at              timestamptz   NOT NULL DEFAULT now()
);

-- The same policy as every other business table (0006): enabled and forced.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT ON tenants TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_connector;
REVOKE TRUNCATE ON tenants, company_settings FROM PUBLIC, stockroom_connector, CURRENT_USER;
