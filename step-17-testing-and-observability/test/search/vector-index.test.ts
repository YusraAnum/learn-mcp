// The vector index (migration 0009) is shared by every company. A small
// company next to a large one must still get its own nearest rules from it.
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant, type Db } from "../../src/db";
import { toVector } from "../../src/search/embedder";
import { ownerClient, shared } from "../helpers/companies";

const BIG = `big-${crypto.randomUUID()}`;
const SMALL = `small-${crypto.randomUUID()}`;

/** Mostly one direction, with a little of its own. */
const near = (direction: number, own: number) => toVector(Array.from({ length: 1024 }, (_, i) => (i === direction ? 1 : i === own ? 0.1 : 0)));
const QUESTION = near(0, 1);

beforeAll(async () => {
  const owner = await ownerClient();
  try {
    // 300 rules of the big company sit right beside the question; the small company's 3 are far away.
    for (const [org, direction, count] of [[BIG, 0, 300], [SMALL, 500, 3]] as const) {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
      await owner.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'rules', 'Rules')", [org]);
      await owner.query(
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
         SELECT $1, 'rules', n, 'Rule ' || n, v::vector, 'index-test' FROM unnest($2::text[]) WITH ORDINALITY AS t (v, n)`,
        [org, Array.from({ length: count }, (_, i) => near(direction, 600 + i))],
      );
      await owner.query("COMMIT");
    }
  } finally {
    await owner.end();
  }
});

const SEARCH = "SELECT line FROM policy_passages WHERE org_id = $1 ORDER BY embedding <=> $2::vector LIMIT 3";
/** At this size the planner would rather sort. This makes it use the vector index, as it does on a large table. */
const preferIndex = (db: Db) => db.query("SELECT set_config('enable_sort', 'off', true)");

describe("a small company beside a large one", () => {
  it("gets all three of its rules through the vector index", async () => {
    const { plan, rows } = await forTenant(shared(SMALL), async (db) => {
      await preferIndex(db);
      const plan = await db.query<{ "QUERY PLAN": string }>(`EXPLAIN ${SEARCH}`, [SMALL, QUESTION]);
      return { plan: plan.map((r) => r["QUERY PLAN"]).join("\n"), rows: await db.query(SEARCH, [SMALL, QUESTION]) };
    });
    expect(plan).toContain("policy_passages_embedding_hnsw");
    expect(rows).toHaveLength(3);
  });

  it("would get too few without the iterative scan, so the setting in src/db.ts matters", async () => {
    const rows = await forTenant(shared(SMALL), async (db) => {
      await preferIndex(db);
      await db.query("SELECT set_config('hnsw.iterative_scan', 'off', true)");
      return db.query(SEARCH, [SMALL, QUESTION]);
    });
    expect(rows.length).toBeLessThan(3);
  });
});
