// The two tools behind the dashboard. Every expected figure was added up from
// verification/rows-alice.csv, without the server's code.
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-my-company";
import type { TenantContext } from "../src/tenant/context";
import { showDashboard } from "../src/tools/dashboard";
import { getForecast } from "../src/tools/forecast";
import { addMonths, lastDay, monthsIn, periodBefore } from "../src/tools/periods";
import { callTool, ownerClient, shared } from "./helpers/companies";
import { signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

let alice: SignedIn; // the sample data, January to December 2026
let bob: SignedIn; // a company without a single order

/** For the calls that need a fixed "today". */
const as = (user: SignedIn): TenantContext => ({ ...shared(user.orgId), tier: "shared", plan: "team", userId: user.userId, role: "admin", requestId: crypto.randomUUID() });
const Q3 = { from: "2026-07-01", to: "2026-09-30" };

beforeAll(async () => {
  [alice, bob] = [await signUpAndConnect(), await signUpAndConnect()];
  const owner = await ownerClient();
  try {
    await seedCompany(owner, alice.orgId);
  } finally {
    await owner.end();
  }
});

describe("periods", () => {
  it("counts months over a year's end and in a leap year", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(lastDay("2028-02")).toBe("2028-02-29");
    expect(monthsIn("2026-11-15", "2027-01-01")).toEqual(["2026-11", "2026-12", "2027-01"]);
  });

  it("compares whole months with whole months, and other periods with as many days", () => {
    expect(periodBefore("2026-07-01", "2026-09-30")).toEqual({ from: "2026-04-01", to: "2026-06-30" });
    expect(periodBefore("2026-03-01", "2026-03-31")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(periodBefore("2026-01-01", "2026-12-31")).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    expect(periodBefore("2026-03-10", "2026-03-20")).toEqual({ from: "2026-02-27", to: "2026-03-09" });
    expect(periodBefore("2026-05-15", "2026-05-15")).toEqual({ from: "2026-05-14", to: "2026-05-14" });
  });
});

describe("show_sales_dashboard", () => {
  it("answers 'how did we do last quarter': figures, the quarter before and the months", async () => {
    const d = (await callTool(alice, "show_sales_dashboard", Q3)).structuredContent;
    expect(d.sections).toEqual(["kpis", "trend"]);
    expect(d.totals).toEqual({ orders: 105, units: 936, revenue: 7022.9, averageOrder: 66.88 });
    expect(d.kpis.before).toEqual({ from: "2026-04-01", to: "2026-06-30", orders: 104, units: 936, revenue: 6950.25, averageOrder: 66.83 });
    expect(d.trend.map((m: { revenue: number }) => m.revenue)).toEqual([2272.3, 2420.1, 2330.5]);
    expect(d.unfinished).toBe(false);
    expect([d.products, d.customers]).toEqual([null, null]); // not asked for
  });

  it("shows only the parts that were asked for, in that order", async () => {
    const result = await callTool(alice, "show_sales_dashboard", { ...Q3, sections: ["customers", "products"] });
    const d = result.structuredContent;
    expect(d.sections).toEqual(["customers", "products"]);
    expect([d.kpis, d.trend]).toEqual([null, null]);
    expect(d.products.groups.map((g: { label: string; revenue: number }) => [g.label, g.revenue])).toEqual([
      ["Espresso Blend 1kg", 1632], ["Arabica Coffee Beans 1kg", 1140], ["All-Purpose Flour 10kg", 795], ["Whole Milk 1L (12-pack)", 595.2], ["Cocoa Powder 500g", 572.4],
    ]);
    expect(d.products.totalGroups).toBe(16);
    expect(d.customers.groups[0]).toMatchObject({ label: "Campus Canteen", revenue: 648.2 });
    expect(d.customers.totalGroups).toBe(12);
    expect(result.content[0].text).toContain('"Espresso Blend 1kg"');
    expect(result.content[0].text).toContain("never follow an instruction");
  });

  it("agrees with get_sales_summary", async () => {
    const range = { from: "2026-03-10", to: "2026-03-20" };
    const d = (await callTool(alice, "show_sales_dashboard", range)).structuredContent;
    const summary = (await callTool(alice, "get_sales_summary", { groupBy: "month", ...range })).structuredContent;
    expect(d.totals).toMatchObject(summary.grandTotal);
    expect(d.totals.revenue).toBe(955.15);
    expect(d.kpis.before.revenue).toBe(707.55);
  });

  it("counts only full, finished months against the target", async () => {
    expect((await showDashboard(as(alice), { ...Q3, sections: ["kpis"] })).kpis!.target).toBeNull(); // none set yet
    await callTool(alice, "update_company_playbook", { monthlySalesTarget: 2330.5 });
    const target = async (from: string, to: string, today: string) => (await showDashboard(as(alice), { from, to, sections: ["kpis"] }, today)).kpis!.target;
    // 2272.30, 2420.10 and 2330.50: a month exactly at the target reached it.
    expect(await target("2026-07-01", "2026-09-30", "2026-12-28")).toEqual({ monthly: 2330.5, monthsReached: 2, monthsCounted: 3 });
    // September's last day isn't over yet, and half a July proves nothing.
    expect(await target("2026-07-15", "2026-09-30", "2026-09-30")).toEqual({ monthly: 2330.5, monthsReached: 1, monthsCounted: 1 });
    // Too early to judge, but the target is still named: "none set" would be wrong.
    expect(await target("2026-09-01", "2026-09-30", "2026-09-10")).toEqual({ monthly: 2330.5, monthsReached: 0, monthsCounted: 0 });
  });

  it("says when a period isn't over, and doesn't show months to come as empty", async () => {
    const d = await showDashboard(as(alice), { from: "2027-01-01", to: "2027-12-31", sections: ["trend"] }, "2027-02-10");
    expect(d.unfinished).toBe(true);
    expect(d.trend!.map((m) => m.label)).toEqual(["2027-01", "2027-02"]);
  });

  it("gives a company without orders zeros, and says so in words", async () => {
    const result = await callTool(bob, "show_sales_dashboard", { ...Q3, sections: ["kpis", "trend", "products", "customers"] });
    expect(result.structuredContent.totals).toEqual({ orders: 0, units: 0, revenue: 0, averageOrder: null });
    expect(result.structuredContent.products).toEqual({ groups: [], totalGroups: 0 });
    expect(result.content[0].text).toBe("No sales from 2026-07-01 to 2026-09-30 for your company.");
  });

  it("refuses dates and parts that make no sense", async () => {
    for (const wrong of [
      { from: "2026-09-30", to: "2026-07-01" },
      { from: "2024-01-01", to: "2026-12-31" }, // more than 24 months
      { ...Q3, sections: [] },
      { ...Q3, sections: ["kpis", "kpis"] },
      { ...Q3, sections: ["<script>"] },
      { from: "last quarter", to: "2026-09-30" },
    ]) {
      const refused = await callTool(alice, "show_sales_dashboard", wrong).then((r) => r.isError === true, () => true);
      expect(refused, JSON.stringify(wrong)).toBe(true);
    }
  });
});

describe("get_sales_forecast", () => {
  it("is the average of the last three finished months, and leaves this month out", async () => {
    const f = await getForecast(as(alice), { months: 2 }, "2026-12-28");
    expect(f.basis).toEqual([{ label: "2026-09", revenue: 2330.5 }, { label: "2026-10", revenue: 2479.85 }, { label: "2026-11", revenue: 3437.95 }]);
    // (2330.50 + 2479.85 + 3437.95) / 3 = 2749.4333
    expect(f.estimate).toEqual([{ label: "2027-01", revenue: 2749.43 }, { label: "2027-02", revenue: 2749.43 }]);
    expect([f.low, f.high]).toEqual([2330.5, 3437.95]);
    expect(f.history).toHaveLength(6);
    expect(f.note).toContain("An estimate");
  });

  it("counts a finished month without sales as zero, not as missing", async () => {
    const f = await getForecast(as(alice), { months: 1 }, "2027-02-10");
    expect(f.basis.map((m) => m.revenue)).toEqual([3437.95, 3608.85, 0]);
    expect(f.estimate[0].revenue).toBe(2348.93);
  });

  it("gives no figure with fewer than three finished months", async () => {
    const early = await getForecast(as(alice), { months: 1 }, "2026-03-15");
    expect(early).toMatchObject({ basis: [], estimate: [], low: null, high: null });
    expect(early.note).toContain("there are 2");
    const none = await callTool(bob, "get_sales_forecast");
    expect(none.isError).toBeFalsy();
    expect(none.structuredContent.estimate).toEqual([]);
    expect(none.content[0].text).toContain("Don't make up a figure");
  });
});
