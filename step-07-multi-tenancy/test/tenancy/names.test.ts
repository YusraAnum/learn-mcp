// The helpers every later step uses to name things outside Postgres.
import { describe, it, expect } from "vitest";
import { tenantEnvelopeSchema, tenantKey, tenantObjectName, toEnvelope } from "../../src/tenant/names";

const a = { orgId: "orgA", userId: "alice" };
const b = { orgId: "orgB", userId: "bob" };

describe("tenantKey", () => {
  it("starts with the company, so two companies never share an entry", () => {
    expect(tenantKey(a, "settings")).toBe("org:orgA:settings");
    expect(tenantKey(b, "settings")).not.toBe(tenantKey(a, "settings"));
  });

  it("keeps different parts different, whatever characters they hold", () => {
    expect(tenantKey(a, "x:y")).not.toBe(tenantKey(a, "x", "y"));
    expect(tenantKey(a, "../org:orgB:settings")).toMatch(/^org:orgA:[^:]+$/);
  });

  it("refuses an empty name, or a company ID that could reach into another's names", () => {
    expect(() => tenantKey(a)).toThrow();
    expect(() => tenantKey(a, "")).toThrow();
    for (const orgId of ["", "orgA:settings", "org A", "a/b"]) expect(() => tenantKey({ orgId }, "x"), orgId).toThrow();
  });
});

describe("tenantObjectName", () => {
  it("names one object per user in a company, or one for the company", () => {
    expect(tenantObjectName(a)).toBe("org:orgA:user:alice");
    expect(tenantObjectName(a, "company")).toBe("org:orgA");
    expect(tenantObjectName({ ...a, orgId: "orgB" })).not.toBe(tenantObjectName(a)); // same person, two companies
    expect(() => tenantObjectName({ orgId: "orgA", userId: "x:y" })).toThrow();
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
