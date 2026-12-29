// What Stockroom sells: three plans, and what each kind of call costs. The only
// place with these numbers; the tools, the plans page and the tests read them here.
export const PLANS = {
  free: { name: "Free", dollarsPerMonth: 0, callsPerMonth: 100 },
  pro: { name: "Pro", dollarsPerMonth: 29, callsPerMonth: 2_000 },
  team: { name: "Team", dollarsPerMonth: 99, callsPerMonth: 10_000 },
} as const;
export type Plan = keyof typeof PLANS;
export type PaidPlan = Exclude<Plan, "free">;

const ORDER: Plan[] = ["free", "pro", "team"];
/** Work that started on one plan stops if the company now has a lower one. An upgrade stops nothing. */
export const isLowerPlan = (now: Plan, started: Plan): boolean => ORDER.indexOf(now) < ORDER.indexOf(started);

/** A report of a year or more reads every order in it, so it counts for more. */
export const BIG_REPORT_CALLS = 25;

/**
 * Tools that count for nothing. A company that has used up its month must still
 * see why and be able to change it. The two status tools follow work that was
 * already counted, and a screen repeats them by itself while it waits.
 */
export const FREE_TOOLS = new Set(["get_my_plan", "change_plan", "get_import_status", "get_report_status"]);

/** Months are UTC everywhere, so nobody's month ends twice. */
export const monthOf = (now = new Date()): string => now.toISOString().slice(0, 7);
export const nextMonth = (now = new Date()): string => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
export const count = (n: number): string => n.toLocaleString("en-US");
