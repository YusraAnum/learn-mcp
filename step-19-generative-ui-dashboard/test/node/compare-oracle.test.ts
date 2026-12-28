// A comparison that calls everything a match would prove nothing.
import { describe, expect, it } from "vitest";
import { readCases, sameValue, valueAt } from "../../scripts/compare-oracle";

describe("the comparison with the oracle", () => {
  it("matches money to the cent, with or without commas", () => {
    expect(sameValue("1,234.50", 1234.5)).toBe(true);
    expect(sameValue("0.3", 0.1 + 0.2)).toBe(true);
    expect(sameValue("1234.51", 1234.5)).toBe(false);
  });
  it("never matches a missing value, an empty answer or other text", () => {
    expect(sameValue("0", undefined)).toBe(false);
    expect(sameValue("0", null)).toBe(false);
    expect(sameValue("", 0)).toBe(false);
    expect(sameValue("Mocha House", "Mocha")).toBe(false);
  });
  it("finds a value inside a list, and nothing where there is nothing", () => {
    expect(valueAt({ groups: [{ label: "A" }] }, "groups.0.label")).toBe("A");
    expect(valueAt({ orders: [] }, "orders.length")).toBe(0);
    expect(valueAt({}, "groups.0.label")).toBeUndefined();
  });
  it("reads the table, and refuses a case that nobody has worked out", () => {
    const row = (answer: string) => `| # | User |\n| 1 | Alice | Total? | \`get_sales_summary {"groupBy":"month"}\` | \`grandTotal.revenue\` | ${answer} | my SQL |`;
    expect(readCases(row("5.00"))[0]).toMatchObject({ who: "alice", tool: "get_sales_summary", args: { groupBy: "month" }, path: "grandTotal.revenue", expected: "5.00" });
    expect(() => readCases(row(""))).toThrow(/still empty/);
    expect(() => readCases("")).toThrow(/no cases/);
  });
});
