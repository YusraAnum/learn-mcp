// The Worker's connection to Postgres (src/db.ts), tested inside the Workers
// runtime through the real HYPERDRIVE binding, which in tests points at the
// test Postgres as the connector role.
import { describe, it, expect } from "vitest";
import { forTenant } from "../src/db";

const acme = { orgId: "test-org-acme", database: "HYPERDRIVE" };

describe("forTenant(): the Worker's only way into Postgres", () => {
  it("connects through the HYPERDRIVE binding as the connector, not the owner", async () => {
    const rows = await forTenant(acme, (db) =>
      db.query<{ who: string; answer: number }>("SELECT current_user AS who, $1::int + 1 AS answer", [41]),
    );
    expect(rows).toEqual([{ who: "stockroom_connector", answer: 42 }]);
  });

  it("sets the company for this transaction only, from its argument", async () => {
    const inside = await forTenant(acme, (db) =>
      db.query<{ tenant: string | null }>("SELECT current_setting('app.tenant_id', true) AS tenant"),
    );
    expect(inside[0].tenant).toBe("test-org-acme");
  });

  it("refuses to write in a read transaction, because it is READ ONLY", async () => {
    await expect(
      forTenant(acme, (db) => db.query("INSERT INTO audit_log (org_id, user_id, request_id, action, outcome) VALUES ($1, 'x', gen_random_uuid(), 'x', 'ok')", [acme.orgId])),
    ).rejects.toMatchObject({ code: "25006" }); // read_only_sql_transaction
  });

  it("can't change the schema even in a write transaction: the connector has no CREATE", async () => {
    await expect(
      forTenant(acme, (db) => db.query("CREATE TABLE should_not_exist (id int)"), { write: true }),
    ).rejects.toMatchObject({ code: "42501" }); // insufficient_privilege
  });

  it("treats parameters as values, never as SQL", async () => {
    const attack = "x'; DROP TABLE audit_log; --";
    const rows = await forTenant(acme, (db) => db.query<{ echoed: string }>("SELECT $1::text AS echoed", [attack]));
    expect(rows[0].echoed).toBe(attack);
  });
});
