// The screens (MCP Apps), as a host sees them: the link on the tool, the ui://
// resource behind it, and the answer the screen is filled with.
import { beforeAll, describe, expect, it } from "vitest";
import { postMcp, rpc, signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

const SCREENS = {
  get_low_stock_products: "ui://stockroom/stock-table-v2.html",
  open_reorder_form: "ui://stockroom/reorder-form-v2.html",
  get_purchase_order: "ui://stockroom/order-card-v2.html",
  record_daily_sales: "ui://stockroom/confirm-card-v1.html",
  show_week_dashboard: "ui://stockroom/week-v2.html",
};

let user: SignedIn;
beforeAll(async () => {
  user = await signUpAndConnect();
});

describe("the tool list", () => {
  // Found on 2 January 2027: ChatGPT connected, read the list, and had no tools.
  it("has only patterns that a client in another language can read", async () => {
    const { tools } = await rpc(user.token, "tools/list");
    const patterns: string[] = [];
    JSON.stringify(tools, (key, value) => {
      if (key === "pattern" && typeof value === "string") patterns.push(value);
      return value;
    });
    expect(patterns.length).toBeGreaterThan(0);
    expect(patterns.filter((p) => /\\[pP]\{|\\u/.test(p))).toEqual([]);
  });
});

describe("a tool with a screen", () => {
  for (const [tool, uri] of Object.entries(SCREENS)) {
    it(`${tool} names a screen that exists`, async () => {
      const { tools } = await rpc(user.token, "tools/list");
      expect(tools.find((t: { name: string }) => t.name === tool)._meta.ui.resourceUri).toBe(uri);
      const { contents } = await rpc(user.token, "resources/read", { uri });
      expect(contents).toHaveLength(1);
      // Hosts show the file as a screen only with this exact type.
      expect(contents[0]).toMatchObject({ uri, mimeType: "text/html;profile=mcp-app" });
    });

    it(`${uri} is one file that loads nothing from outside`, async () => {
      const { contents } = await rpc(user.token, "resources/read", { uri });
      const html: string = contents[0].text;
      expect(html).toContain('<div id="root">');
      // The tags of the page itself: strip the inlined code before looking.
      const tags = html.replace(/<script[^>]*>[\s\S]*?<\/script>/g, (s) => s.slice(0, s.indexOf(">") + 1)).replace(/<style[^>]*>[\s\S]*?<\/style>/g, "");
      expect(tags).not.toMatch(/\b(?:src|href)=/);
      expect(contents[0]._meta.ui.csp).toBeUndefined();
    });
  }

  it("follows the chat's light or dark theme, not the computer's", async () => {
    for (const uri of Object.values(SCREENS)) {
      const { contents } = await rpc(user.token, "resources/read", { uri });
      expect(contents[0].text).toContain("light-dark(");
      expect(contents[0].text).not.toContain("--lightningcss-");
    }
  });

  it("still answers in text, for a client that shows no screens", async () => {
    const result = await rpc(user.token, "tools/call", { name: "get_low_stock_products", arguments: {} });
    expect(result.content[0].text).toBe("Nothing is low. The shop has 0 product(s).");
    expect(result.structuredContent).toMatchObject({ products: [], total: 0 });
  });

  it("gives no screen to a caller who isn't signed in", async () => {
    const res = await postMcp({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: SCREENS.get_low_stock_products } });
    expect(res.status).toBe(401);
  });
});
