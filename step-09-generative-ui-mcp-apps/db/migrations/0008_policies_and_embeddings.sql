-- 0008: search by meaning (book lessons 19.13 to 19.15).
--
-- policy_documents: one row per policy a company loaded.
-- policy_passages:  one row per rule, with the line it came from, so every
--   answer can cite its document and line.
-- products gets a plain-words description and an embedding of it.
--
-- An embedding is 1,024 numbers from the model @cf/baai/bge-m3. Its model's
-- name is stored beside it, because numbers from two models can't be compared.
--
-- The company and the embedding are on the SAME row. With the embeddings in
-- their own table, a vector index can pick other companies' rows first and
-- return too few of yours (lesson 19.13).
--
-- No vector index yet: with a few rules per company, Postgres measures every
-- one of them exactly, and quickly.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE policy_documents (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  document_id text        NOT NULL CHECK (document_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(document_id) <= 64),
  title       text        NOT NULL CHECK (trim(title) <> ''),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE policy_passages (
  org_id          text         NOT NULL CHECK (org_id <> ''),
  document_id     text         NOT NULL,
  line            integer      NOT NULL CHECK (line >= 1), -- the line in the document, from 1
  content         text         NOT NULL CHECK (trim(content) <> ''),
  embedding       vector(1024) NOT NULL,
  embedding_model text         NOT NULL CHECK (embedding_model <> ''),
  PRIMARY KEY (org_id, document_id, line),
  -- Deleting a document deletes its passages, so no old rule is left to be found.
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- The same policy as every other business table (0006): enabled and forced.
ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_documents FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_passages FOR ALL
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- A document is replaced by deleting it (its passages go with it) and
-- inserting the new version. There is no UPDATE right, so a rule's text can
-- never change while its old embedding stays behind.
GRANT SELECT, INSERT, DELETE ON policy_documents TO stockroom_connector;
GRANT SELECT, INSERT         ON policy_passages  TO stockroom_connector;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM PUBLIC, stockroom_connector, CURRENT_USER;

-- Products. The connector can still only read them (0005).
ALTER TABLE products
  ADD COLUMN description                 text CHECK (trim(description) <> ''),
  ADD COLUMN description_embedding       vector(1024),
  ADD COLUMN description_embedding_model text CHECK (description_embedding_model <> ''),
  -- An embedding always comes with its model's name and the text it was made from.
  ADD CONSTRAINT products_embedding_complete CHECK (
    (description_embedding IS NULL) = (description_embedding_model IS NULL)
    AND (description_embedding IS NULL OR description IS NOT NULL)
  );

-- One plain sentence per sample product, for every company that has a copy of
-- the sample catalog. A migration can't list the companies to set them one by
-- one, so FORCE is lifted for the table's owner during this one statement.
-- It is put back before the transaction commits, the ALTER holds a lock that
-- keeps every other session out until then, and the connector stays bound by
-- the policy throughout, because it never owns the table.
ALTER TABLE products NO FORCE ROW LEVEL SECURITY;
UPDATE products AS p SET description = d.description
FROM (VALUES
  ('Arabica Coffee Beans 1kg',  'Whole roasted coffee beans with a smooth, mild taste, to grind fresh for filter coffee.'),
  ('Espresso Blend 1kg',        'Dark roasted coffee with a strong, rich flavour, made for espresso machines.'),
  ('Green Tea 100 bags',        'Light, refreshing tea in single bags, with less caffeine than coffee.'),
  ('Black Tea 500g',            'Strong loose-leaf tea for a classic hot cup, with or without milk.'),
  ('Whole Milk 1L (12-pack)',   'Full-fat milk for lattes, cappuccinos and cereal, to be kept in the fridge.'),
  ('Unsalted Butter 500g',      'Plain butter without salt, for baking pastries and spreading on bread.'),
  ('Paper Cups 12oz (100)',     'Disposable cups for serving hot drinks to take away.'),
  ('Takeaway Lids 12oz (100)',  'Plastic covers that fit 12oz cups and stop hot drinks from spilling on the way.'),
  ('Brown Sugar 1kg',           'Soft sugar with a caramel taste, to sweeten coffee or bake cookies.'),
  ('All-Purpose Flour 10kg',    'Plain wheat flour in a large bag, for bread, cakes and pastry.'),
  ('Vanilla Syrup 750ml',       'Sweet vanilla flavouring to pump into lattes and iced coffee.'),
  ('Caramel Syrup 750ml',       'Sweet, buttery caramel flavouring for coffee drinks and desserts.'),
  ('Napkins (500)',             'Paper napkins for wiping hands and cleaning up small spills at the table.'),
  ('Cocoa Powder 500g',         'Unsweetened chocolate powder for baking brownies and dusting cappuccinos.'),
  ('Hot Chocolate Mix 1kg',     'Sweet chocolate drink powder: a warm drink without coffee that children like.'),
  ('Bottled Water 500ml (24)',  'Small bottles of still drinking water to sell cold or hand out at events.')
) AS d (name, description)
WHERE p.name = d.name;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
