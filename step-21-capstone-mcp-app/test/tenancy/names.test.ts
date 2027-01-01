// The helpers every later step uses to name things outside Postgres.
import { describe, it, expect } from "vitest";
import { tenantEnvelopeSchema, tenantObjectName, toEnvelope } from "../../src/tenant/names";

const a = { orgId: "orgA", userId: "alice" };

describe("tenantObjectName", () => {
  it("names one object per user in a company, or one for the company", () => {
    expect(tenantObjectName(a)).toBe("org:orgA:user:alice");
    expect(tenantObjectName(a, "company")).toBe("org:orgA");
    expect(tenantObjectName({ ...a, orgId: "orgB" })).not.toBe(tenantObjectName(a)); // same person, two companies
    expect(() => tenantObjectName({ orgId: "orgA", userId: "x:y" })).toThrow();
    for (const orgId of ["", "orgA:user:bob", "org A", "a/b"]) expect(() => tenantObjectName({ orgId, userId: "alice" }), orgId).toThrow();
  });
});

describe("TenantEnvelope", () => {
  const envelope = { ...a, requestId: crypto.randomUUID() };

  it("carries the company, user and request, and nothing that could go stale", () => {
    const context = { ...envelope, role: "admin", tier: "shared", database: "HYPERDRIVE" };
    expect(toEnvelope(context)).toEqual(envelope);
  });

  it("refuses an incomplete envelope, or one that claims a role", () => {
    expect(tenantEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(tenantEnvelopeSchema.safeParse({ ...envelope, orgId: undefined }).success).toBe(false);
    expect(tenantEnvelopeSchema.safeParse({ ...envelope, role: "admin" }).success).toBe(false);
  });
});
