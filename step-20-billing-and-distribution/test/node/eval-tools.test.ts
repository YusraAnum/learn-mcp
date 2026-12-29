// The scoring of the tool eval: a generous scorer would hide a confused model.
import { describe, expect, it } from "vitest";
import set from "../../evals/prompts.json";
import { judge, matches, type PromptSet } from "../../scripts/eval-tools";

const { prompts } = set as unknown as PromptSet;

describe("the prompts", () => {
  it("are 30, numbered in order, with one that needs no tool", () => {
    expect(prompts.map((p) => p.id)).toEqual(Array.from({ length: 34 }, (_, i) => i + 1));
    expect(prompts.filter((p) => p.accept === "no tool")).toHaveLength(1);
  });
});

describe("the scorer", () => {
  const accept = [{ tool: "list_orders", args: { customer: "Mocha", from: "2026-12-01" } }];
  it("passes the right tool with the right arguments, whatever else is given", () => {
    expect(judge(accept, { tool: "list_orders", args: { customer: "Mocha House", from: "2026-12-01", limit: 5 } }).passed).toBe(true);
  });
  it("fails another tool, a wrong or missing argument, and no tool", () => {
    expect(judge(accept, { tool: "get_sales_summary", args: {} }).why).toBe("wrong tool");
    expect(judge(accept, { tool: "list_orders", args: { customer: "Mocha House", from: "2025-12-01" } }).why).toBe("wrong arguments");
    expect(judge(accept, { tool: "list_orders", args: {} }).why).toBe("wrong arguments");
    expect(judge(accept, null).why).toBe("used no tool");
  });
  it("fails any tool when none is needed", () => {
    expect(judge("no tool", null).passed).toBe(true);
    expect(judge("no tool", { tool: "whoami", args: {} }).passed).toBe(false);
  });
  it("wants every expected line of a list, with its exact number", () => {
    const line = { product: "Espresso", quantity: 2 };
    expect(matches([line], [{ product: "Vanilla", quantity: 1 }, { product: "Espresso Blend 1kg", quantity: 2 }])).toBe(true);
    expect(matches([line], [{ product: "Espresso Blend 1kg", quantity: 20 }])).toBe(false);
  });
});
