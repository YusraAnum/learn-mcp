// Migration 0008: the policy tables and the product descriptions, through the
// connector. That each company sees only its own rows is in the data matrix
// (test/data-matrix.test.ts), which covers every business table; the forced
// policies and exact grants are in test/roles.test.ts.
import { describe, it, expect, beforeAll } from "vitest";
import { forTenant, type Db } from "../src/db";
import { MARKER, setUpTwoCompanies, shared, type TwoCompanies } from "./helpers/companies";

let c: TwoCompanies;

beforeAll(async () => {
  c = await setUpTwoCompanies();
});

/** Runs a write as Alice's company. */
const asAlice = <T>(work: (db: Db) => Promise<T>) => forTenant(shared(c.aliceOrg), work, { write: true });

const addPassage = (db: Db, orgId: string, documentId: string, line: number, numbers = 1024) =>
  db.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     VALUES ($1, $2, $3, 'A rule', array_fill(1, ARRAY[$4::int])::vector, 'test')`,
    [orgId, documentId, line, numbers],
  );

describe("policy documents and passages", () => {
  it("refuses Alice's transaction writing a document or a passage for Bob's company", async () => {
    await expect(
      asAlice((db) => db.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'planted', 'X')", [c.bobOrg])),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(asAlice((db) => addPassage(db, c.bobOrg, "discounts", 2))).rejects.toMatchObject({ code: "42501" });
  });

  it("deletes a document's passages with it, and leaves Bob's document of the same name alone", async () => {
    await asAlice((db) => db.query("DELETE FROM policy_documents WHERE document_id = 'discounts'")); // no org_id filter, on purpose
    const count = (orgId: string) =>
      forTenant(shared(orgId), (db) => db.query<{ content: string }>("SELECT content FROM policy_passages WHERE document_id = 'discounts'"));
    expect(await count(c.aliceOrg)).toEqual([]);
    expect(await count(c.bobOrg)).toEqual([{ content: `${MARKER} rule` }]);
  });

  it("refuses a passage whose document isn't in the same company, and an embedding of the wrong length", async () => {
    await expect(asAlice((db) => addPassage(db, c.aliceOrg, "no-such-document", 1))).rejects.toMatchObject({ code: "23503" });
    await asAlice((db) => db.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'returns', 'Returns')", [c.aliceOrg]));
    await expect(asAlice((db) => addPassage(db, c.aliceOrg, "returns", 1, 1023))).rejects.toMatchObject({ code: "22000" });
  });

  it("can't edit a passage, so its text and embedding never drift apart", async () => {
    await expect(asAlice((db) => db.query("UPDATE policy_passages SET content = 'Changed'"))).rejects.toMatchObject({ code: "42501" });
  });
});

describe("product descriptions", () => {
  it("gives every sample product one sentence, copied to a new company without an embedding", async () => {
    const rows = await forTenant(shared(c.aliceOrg), (db) =>
      db.query<{ name: string; description: string | null; embedded: boolean }>(
        "SELECT name, description, description_embedding IS NOT NULL AS embedded FROM products ORDER BY product_id",
      ),
    );
    expect(rows).toHaveLength(16);
    for (const row of rows) {
      expect(row.description, row.name).toMatch(/^[A-Z].+\.$/);
      expect(row.embedded).toBe(false);
    }
  });
});
