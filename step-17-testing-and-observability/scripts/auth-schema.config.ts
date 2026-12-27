// For the auth CLI only (npx auth generate), never bundled into the Worker.
// It builds the same Better Auth config as src/auth/auth.ts, but on an empty
// in-memory SQLite database, so the CLI can write the full schema as SQL.
// D1 is SQLite, so the SQL applies to D1 unchanged.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth/auth";

export const auth = createAuth(new DatabaseSync(":memory:"));
