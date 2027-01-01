// Tokens, browsers, rate limits and the list of what a model can reach.
import { SELF } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import { BASE, MCP_URL, postMcp, rpc, signUpAndConnect, uniqueEmail, uniqueIp } from "./helpers/mcp-client";

const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

describe("token checks", () => {
  it("rejects an unsigned token (alg: none) carrying real-looking claims", async () => {
    const { token } = await signUpAndConnect();
    const claims = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    const unsigned = `${b64url({ alg: "none", typ: "JWT" })}.${b64url(claims)}.`;
    expect((await postMcp(listTools, unsigned)).status).toBe(401);
  });

  it("rejects a token whose exp was pushed into the future", async () => {
    // Extending the expiry changes the payload, so the signature no longer matches.
    const { token } = await signUpAndConnect();
    const [header, payload, signature] = token.split(".");
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    claims.exp = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
    expect((await postMcp(listTools, `${header}.${b64url(claims)}.${signature}`)).status).toBe(401);
  });
});

describe("CORS on /mcp", () => {
  it("answers a preflight without asking for a token", async () => {
    const res = await SELF.fetch(MCP_URL, {
      method: "OPTIONS",
      headers: {
        Host: new URL(MCP_URL).host, // browsers always send it; SELF.fetch doesn't
        Origin: "http://localhost:6274",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization, content-type",
      },
    });
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    expect(res.headers.get("Access-Control-Allow-Headers")).toMatch(/Authorization/i);
  });

  it("lets a browser client read the 401's WWW-Authenticate header", async () => {
    const res = await postMcp(listTools);
    expect(res.status).toBe(401);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Access-Control-Expose-Headers")).toMatch(/WWW-Authenticate/);
  });
});

describe("rate limiting", () => {
  it("blocks repeated failed sign-ins from one IP with 429", async () => {
    const ip = uniqueIp();
    const attempt = () =>
      SELF.fetch(`${BASE}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE, "cf-connecting-ip": ip },
        body: JSON.stringify({ email: uniqueEmail("nobody"), password: "wrong-password-123" }),
      });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await attempt()).status);
    expect(statuses.slice(0, 3)).not.toContain(429); // the first 3 are allowed (and fail normally)
    expect(statuses.at(-1)).toBe(429);
  });

  it("ignores a faked X-Forwarded-For, so changing it doesn't reset the limit", async () => {
    const ip = uniqueIp();
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await SELF.fetch(`${BASE}/api/auth/sign-in/email`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE,
          "cf-connecting-ip": ip,
          "X-Forwarded-For": `198.51.100.${i}`,
        },
        body: JSON.stringify({ email: uniqueEmail("nobody"), password: "wrong-password-123" }),
      });
      statuses.push(res.status);
    }
    expect(statuses.at(-1)).toBe(429);
  });
});

describe("consent page", () => {
  it("is sent the redirect address in the signed query, so it can show where the code goes", async () => {
    const { consentUrl } = await signUpAndConnect();
    const query = new URL(consentUrl, BASE).searchParams;
    expect(query.get("redirect_uri")).toBe("http://127.0.0.1:33418/callback");
    expect(query.get("sig")).toBeTruthy();
  });

  it("can't be framed by another site", async () => {
    const res = await SELF.fetch(`${BASE}/consent`);
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });
});

describe("what the model can reach", () => {
  it("offers exactly these tools, and says which write and which can remove something", async () => {
    const { token } = await signUpAndConnect();
    const { tools } = await rpc(token, "tools/list");
    type Tool = { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean } };
    const names = (list: Tool[]) => list.map((t) => t.name).sort();
    expect(names(tools)).toEqual([
      "approve_purchase_order", "cancel_order_remainder", "create_purchase_order", "decide_stock_request", "get_low_stock_products", "get_purchase_order", "get_reorder_settings", "get_shop_settings", "get_stock_level",
      "invite_member", "list_alerts", "list_audit_log", "list_company_members", "list_my_companies", "list_purchase_orders", "list_stock_history", "list_stock_requests",
      "list_suppliers", "mark_alerts_read", "open_reorder_form", "receive_goods", "record_daily_sales", "remove_member", "request_stock_adjustment", "save_product", "save_supplier", "set_buffer_days", "set_reorder_level", "show_week_dashboard", "whoami",
    ]);
    expect(names(tools.filter((t: Tool) => !t.annotations.readOnlyHint))).toEqual([
      "approve_purchase_order", "cancel_order_remainder", "create_purchase_order", "decide_stock_request", "invite_member", "mark_alerts_read", "receive_goods", "record_daily_sales",
      "remove_member", "request_stock_adjustment", "save_product", "save_supplier", "set_buffer_days", "set_reorder_level",
    ]);
    expect(names(tools.filter((t: Tool) => t.annotations.destructiveHint))).toEqual(["cancel_order_remainder", "remove_member", "save_product", "save_supplier", "set_buffer_days", "set_reorder_level"]);
    expect(names(tools.filter((t: Tool) => t.annotations.openWorldHint))).toEqual([]); // nothing leaves this server
  });

  it("offers no resources or prompts that nobody chose", async () => {
    const { token } = await signUpAndConnect();
    await expect(rpc(token, "resources/read", { uri: "note://00000000-0000-4000-8000-000000000000" })).rejects.toThrow();
    await expect(rpc(token, "prompts/get", { name: "summarize_notes", arguments: {} })).rejects.toThrow();
  });
});
