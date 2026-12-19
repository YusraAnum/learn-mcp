// The Worker's connection to Postgres (src/db.ts), tested inside the Workers
// runtime against the real test database, with pg exactly as deployed.
import { describe, it, expect } from "vitest";
import { readOnly } from "../src/db";

describe("readOnly(): the Worker's only way into Postgres", () => {
  it("connects from the Workers runtime and runs a parameterized query", async () => {
    const rows = await readOnly((db) => db.query<{ answer: number }>("SELECT $1::int + 1 AS answer", [41]));
    expect(rows).toEqual([{ answer: 42 }]);
  });

  it("sees the tables the migration runner created", async () => {
    const rows = await readOnly((db) =>
      db.query<{ name: string }>("SELECT to_regclass('schema_migrations')::text AS name"),
    );
    expect(rows[0].name).toBe("schema_migrations");
  });

  it("refuses to write, because every transaction is READ ONLY", async () => {
    await expect(
      readOnly((db) => db.query("CREATE TABLE should_not_exist (id int)")),
    ).rejects.toMatchObject({ code: "25006" }); // read_only_sql_transaction

    const rows = await readOnly((db) =>
      db.query<{ name: string | null }>("SELECT to_regclass('should_not_exist')::text AS name"),
    );
    expect(rows[0].name).toBeNull();
  });

  it("passes a SQL error to the caller and still works on the next call", async () => {
    await expect(readOnly((db) => db.query("SELECT * FROM no_such_table"))).rejects.toMatchObject({
      code: "42P01", // undefined_table
    });
    const rows = await readOnly((db) => db.query<{ ok: number }>("SELECT 1 AS ok"));
    expect(rows).toEqual([{ ok: 1 }]);
  });

  it("treats parameters as values, never as SQL", async () => {
    const attack = "x'; DROP TABLE schema_migrations; --";
    const rows = await readOnly((db) => db.query<{ echoed: string }>("SELECT $1::text AS echoed", [attack]));
    expect(rows[0].echoed).toBe(attack);
  });
});
