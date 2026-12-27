// The role check, run against the test Postgres after every migration has
// been applied: the connector can't skip row-level security, has exactly the
// rights it needs, and nobody can TRUNCATE. Same SQL as npm run db:roles.
import { env } from "cloudflare:test";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "pg";
import { checkRoles, CONNECTOR, type RoleReport } from "../scripts/role-checks";

const testEnv = env as unknown as { TEST_OWNER_URL: string };

let client: Client;
let report: RoleReport;

beforeAll(async () => {
  client = new Client({ connectionString: testEnv.TEST_OWNER_URL });
  client.on("error", () => {});
  await client.connect();
  report = await checkRoles(client);
});

afterAll(async () => {
  await client.end();
});

describe("the role check", () => {
  it(`reads rolbypassrls for ${CONNECTOR} and fails if it is true`, async () => {
    const { rows } = await client.query<{ rolbypassrls: boolean }>(
      "SELECT rolbypassrls FROM pg_roles WHERE rolname = $1",
      [CONNECTOR],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].rolbypassrls).toBe(false);
  });

  it("finds the connector is no superuser, no neon_superuser member, and can't create roles or databases", () => {
    expect(report.connector).toEqual({
      exists: true,
      superuser: false,
      bypassRls: false,
      createRole: false,
      createDb: false,
      neonSuperuser: false,
    });
  });

  it("finds no problem: exact grants, no CREATE, no SECURITY DEFINER, no owner-rights view, no TRUNCATE", () => {
    expect(report.problems).toEqual([]);
  });

  it("knows who owns the tables, and that owner is not a superuser", () => {
    expect(report.owner).toMatchObject({ name: "stockroom_owner", superuser: false });
  });
});
