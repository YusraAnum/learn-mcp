-- 0010: each company's playbook: its sales target, product terms and sign-off
-- steps. The company-playbook skill (src/skills/company-playbook.ts) is built
-- from this row on every read, so there is no second copy to go stale.
--
-- One row per company. The two lists are jsonb because a playbook is always
-- read and replaced whole: nothing joins to one of its lines. The limits here
-- are a second lock; src/tools/playbook.ts checks every field first.

CREATE TABLE company_playbooks (
  org_id               text          PRIMARY KEY CHECK (org_id <> ''),
  monthly_sales_target numeric(12,2) CHECK (monthly_sales_target > 0),
  product_terms        jsonb         NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(product_terms) = 'array' AND length(product_terms::text) <= 20000),
  sign_off_steps       jsonb         NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(sign_off_steps) = 'array' AND length(sign_off_steps::text) <= 10000),
  updated_at           timestamptz   NOT NULL DEFAULT now()
);

-- The same policy as every other business table (0006): enabled and forced.
ALTER TABLE company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbooks FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_playbooks FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_playbooks TO stockroom_connector;
REVOKE TRUNCATE ON company_playbooks FROM PUBLIC, stockroom_connector, CURRENT_USER;
