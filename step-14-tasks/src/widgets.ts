// The screens this server can show in the chat (MCP Apps). Each is one HTML file
// built from widgets/ by npm run build:widgets, served as a ui:// resource. A
// tool names the resource in _meta.ui.resourceUri; the host (Claude, ChatGPT)
// reads it, shows it in a sandboxed frame and passes in the tool's result.
//
// The files are the same for every company and hold no data. Data reaches a
// screen only as the result of a tool call, which is scoped to the caller.
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import orderFormHtml from "../widgets/dist/order-form.html?raw";
import ordersTableHtml from "../widgets/dist/orders-table.html?raw";
import salesChartHtml from "../widgets/dist/sales-chart.html?raw";
import taskStatusHtml from "../widgets/dist/task-status.html?raw";

// Hosts keep a copy of a screen by its address. Raise the version when a screen
// changes after a deploy, or people may keep seeing the old one.
export const ORDERS_TABLE_URI = "ui://stockroom/orders-table-v1.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart-v1.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form-v1.html";
export const TASK_STATUS_URI = "ui://stockroom/task-status-v1.html";

const SCREENS = [
  {
    name: "Orders table",
    uri: ORDERS_TABLE_URI,
    description: "Individual orders in a table, with buttons for the next and previous page. Shown by list_orders.",
    html: ordersTableHtml,
  },
  {
    name: "Sales chart",
    uri: SALES_CHART_URI,
    description: "Revenue as a bar chart, by month, product or customer. Shown by get_sales_summary.",
    html: salesChartHtml,
  },
  {
    name: "Order form",
    uri: ORDER_FORM_URI,
    description: "A form to fill in and save one new order. Shown by open_order_form.",
    html: orderFormHtml,
  },
  {
    name: "Task status",
    uri: TASK_STATUS_URI,
    description: "Where a sales report is, step by step, and then the report. Shown by generate_sales_report.",
    html: taskStatusHtml,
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
