// The screens (MCP Apps), as a host sees them: the link on the tool, the ui://
// resource behind it, and the answer the screen is filled with.
import { beforeAll, describe, expect, it } from "vitest";
import { postMcp, rpc, signUpAndConnect, type SignedIn } from "./helpers/mcp-client";

const SCREENS = {
  list_orders: "ui://stockroom/orders-table-v1.html",
  get_sales_summary: "ui://stockroom/sales-chart-v2.html",
  open_order_form: "ui://stockroom/order-form-v1.html",
  generate_sales_report: "ui://stockroom/task-status-v2.html",
  show_sales_dashboard: "ui://stockroom/sales-dashboard-v2.html",
  get_sales_forecast: "ui://stockroom/sales-forecast-v1.html",
  view_draft: "ui://stockroom/order-draft-v2.html",
  get_import_status: "ui://stockroom/import-status-v1.html",
  get_my_plan: "ui://stockroom/my-plan-v1.html",
};

let user: SignedIn;
beforeAll(async () => {
  user = await signUpAndConnect();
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
    const result = await rpc(user.token, "tools/call", { name: "list_orders", arguments: {} });
    expect(result.content[0].text).toBe("No orders match these filters in your company.");
    expect(result.structuredContent).toMatchObject({ orders: [], totalMatching: 0 });
  });

  it("gives no screen to a caller who isn't signed in", async () => {
    const res = await postMcp({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: SCREENS.list_orders } });
    expect(res.status).toBe(401);
  });
});
