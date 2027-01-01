// Passwords are hashed in a Durable Object (src/auth/password-hasher.ts),
// because scrypt needs more CPU than the free plan gives a Worker request.
import { env, SELF } from "cloudflare:test";
import { hashPassword } from "better-auth/crypto";
import { describe, expect, it, vi } from "vitest";
import { PasswordHasher, passwordInDurableObject } from "../src/auth/password-hasher";

const db = (env as unknown as { AUTH_DB: D1Database }).AUTH_DB;
const PASSWORD = "a-test-password-1";
let calls = 0;

const post = (path: string, body: object) =>
  SELF.fetch(`http://localhost:8787/api/auth${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost:8787", "cf-connecting-ip": `10.9.0.${++calls}` },
    body: JSON.stringify(body),
  });

describe("password hashing", () => {
  it("accepts the right password and refuses a wrong one", async () => {
    const hash = await passwordInDurableObject.hash(PASSWORD);
    expect(await passwordInDurableObject.verify({ hash, password: PASSWORD })).toBe(true);
    expect(await passwordInDurableObject.verify({ hash, password: "a-test-password-2" })).toBe(false);
  });

  it("still accepts a password saved before this change, and salts every hash", async () => {
    const before = await hashPassword(PASSWORD); // Better Auth's own, as it ran in the Worker
    expect(await passwordInDurableObject.verify({ hash: before, password: PASSWORD })).toBe(true);
    expect(await passwordInDurableObject.hash(PASSWORD)).not.toBe(await passwordInDurableObject.hash(PASSWORD));
  });

  it("is what sign-up and sign-in really use, and only a hash is stored", async () => {
    const hash = vi.spyOn(PasswordHasher.prototype, "hash");
    const verify = vi.spyOn(PasswordHasher.prototype, "verify");
    const email = `hash-${crypto.randomUUID()}@example.test`;
    expect((await post("/sign-up/email", { name: "Hash", email, password: PASSWORD })).status).toBe(200);
    expect(hash).toHaveBeenCalledOnce();
    expect((await post("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
    expect(verify).toHaveBeenCalledOnce();
    expect((await post("/sign-in/email", { email, password: "wrong-password-1" })).status).toBe(401);
    const row = await db.prepare('SELECT a.password FROM "account" a JOIN "user" u ON u.id = a."userId" WHERE u.email = ?').bind(email).first<{ password: string }>();
    expect(row?.password).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
  });
});
