-- 0006: row-level security on every business table (book lessons 19.8, 19.9).
--
-- Until now, the only thing keeping companies apart was "WHERE org_id = $1"
-- in every query. One forgotten filter would leak. From here on the database
-- itself refuses: each statement sees and writes only the rows of the company
-- set for its transaction, whatever its WHERE clause says.
--
-- - ENABLE turns the policies on. FORCE applies them to the table's owner
--   too, so no role we connect as skips them by accident. (Superusers and
--   roles with BYPASSRLS still skip them: on Neon that includes neondb_owner,
--   which is why the Worker connects only as stockroom_connector.)
-- - One policy per table, FOR ALL commands and for ALL roles (no TO clause),
--   not only for the connector: the owner's seed and any later migration that
--   touches business rows must set the company the same way.
-- - USING decides which existing rows a statement can see, update or delete.
--   WITH CHECK decides which rows it may write. Both compare org_id with the
--   company set by forTenant():  set_config('app.tenant_id', $1, true).
-- - current_setting('app.tenant_id', true) returns NULL (or '' later in the
--   session) when no company is set, and org_id is never NULL or '', so a
--   statement with no company sees no rows and writes none: it fails closed.

ALTER TABLE customers   ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers   FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customers FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE categories  ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories  FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON categories FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE products    ENABLE ROW LEVEL SECURITY;
ALTER TABLE products    FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON products FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE orders      ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders      FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON orders FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_items FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
