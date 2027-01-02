// The screens this server can show in the chat (MCP Apps). Each is one HTML file
// built from widgets/ by npm run build:widgets, served as a ui:// resource. A
// tool names the resource in _meta.ui.resourceUri; the host (Claude, ChatGPT)
// reads it, shows it in a sandboxed frame and passes in the tool's result.
//
// The files are the same for every company and hold no data. Data reaches a
// screen only as the result of a tool call, which is scoped to the caller.
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import confirmCardHtml from "../widgets/dist/confirm-card.html?raw";
import orderCardHtml from "../widgets/dist/order-card.html?raw";
import reorderFormHtml from "../widgets/dist/reorder-form.html?raw";
import stockTableHtml from "../widgets/dist/stock-table.html?raw";
import weekHtml from "../widgets/dist/week.html?raw";

interface ScreenFile {
  name: string;
  /**
   * ui://stockroom/<name>-v1.html. Hosts keep a copy of a screen by its address:
   * raise the version when a screen changes after a deploy.
   */
  uri: string;
  /** When this screen fits, and when another one does. */
  description: string;
  html: string;
}

export const STOCK_TABLE_URI = "ui://stockroom/stock-table-v2.html";
export const ORDER_CARD_URI = "ui://stockroom/order-card-v2.html";
export const CONFIRM_URI = "ui://stockroom/confirm-card-v1.html";
export const WEEK_URI = "ui://stockroom/week-v2.html";
export const REORDER_FORM_URI = "ui://stockroom/reorder-form-v1.html";

// Each also needs its name in WIDGETS in scripts/build-widgets.ts.
const SCREENS: ScreenFile[] = [
  {
    name: "stock-table",
    uri: STOCK_TABLE_URI,
    description: "Several products with their stock and status, the most urgent first. For one product, a sentence is enough.",
    html: stockTableHtml,
  },
  {
    name: "reorder-form",
    uri: REORDER_FORM_URI,
    description: "An order for one product, with a suggested quantity to check and change. For when the user hasn't said how many.",
    html: reorderFormHtml,
  },
  {
    name: "order-card",
    uri: ORDER_CARD_URI,
    description: "One order with its history, and for a manager the buttons to approve or reject it. For a new order, use the reorder form.",
    html: orderCardHtml,
  },
  {
    name: "confirm-card",
    uri: CONFIRM_URI,
    description: "What is about to be saved, word for word, and the button that saves it. Every tool that changes something important opens it.",
    html: confirmCardHtml,
  },
  {
    name: "week",
    uri: WEEK_URI,
    description: "The shop's last 7 days in four parts: sold, low stock, goods in and damaged, and orders. For one of these alone, use its own screen or a sentence.",
    html: weekHtml,
  },
];

/** Registers every screen, on each request, like the tools. */
export function registerWidgets(server: McpServer): void {
  for (const { name, uri, description, html } of SCREENS) {
    registerAppResource(server, name, uri, { description }, async () => ({
      contents: [
        {
          uri,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          // No csp entry: a screen loads nothing and calls no address, so the
          // host's default (block everything outside) is what we want.
          _meta: { ui: { prefersBorder: true } },
        },
      ],
    }));
  }
}
