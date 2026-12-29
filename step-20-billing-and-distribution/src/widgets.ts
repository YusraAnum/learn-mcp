// The screens this server can show in the chat (MCP Apps). Each is one HTML file
// built from widgets/ by npm run build:widgets, served as a ui:// resource. A
// tool names the resource in _meta.ui.resourceUri; the host (Claude, ChatGPT)
// reads it, shows it in a sandboxed frame and passes in the tool's result.
//
// The files are the same for every company and hold no data. Data reaches a
// screen only as the result of a tool call, which is scoped to the caller.
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import importStatusHtml from "../widgets/dist/import-status.html?raw";
import myPlanHtml from "../widgets/dist/my-plan.html?raw";
import orderDraftHtml from "../widgets/dist/order-draft.html?raw";
import orderFormHtml from "../widgets/dist/order-form.html?raw";
import ordersTableHtml from "../widgets/dist/orders-table.html?raw";
import salesChartHtml from "../widgets/dist/sales-chart.html?raw";
import salesDashboardHtml from "../widgets/dist/sales-dashboard.html?raw";
import salesForecastHtml from "../widgets/dist/sales-forecast.html?raw";
import taskStatusHtml from "../widgets/dist/task-status.html?raw";

// Hosts keep a copy of a screen by its address. Raise the version when a screen
// changes after a deploy, or people may keep seeing the old one.
export const DASHBOARD_URI = "ui://stockroom/sales-dashboard-v2.html";
export const FORECAST_URI = "ui://stockroom/sales-forecast-v1.html";
export const DRAFT_URI = "ui://stockroom/order-draft-v2.html";
export const IMPORT_STATUS_URI = "ui://stockroom/import-status-v1.html";
export const MY_PLAN_URI = "ui://stockroom/my-plan-v1.html";
export const ORDERS_TABLE_URI = "ui://stockroom/orders-table-v1.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart-v2.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form-v1.html";
export const TASK_STATUS_URI = "ui://stockroom/task-status-v2.html";

// Built from the parts in widgets/library/. Each description says when the
// screen fits and when another one does.
const SCREENS = [
  {
    name: "Sales dashboard",
    uri: DASHBOARD_URI,
    description: "One screen with the parts that fit the question: KPI cards, a chart by month, top products, top customers. For an open question about a period. Shown by show_sales_dashboard.",
    html: salesDashboardHtml,
  },
  {
    name: "Sales forecast",
    uri: FORECAST_URI,
    description: "An estimate for the next months beside the real months it comes from. Never for past sales. Shown by get_sales_forecast.",
    html: salesForecastHtml,
  },
  {
    name: "Draft order",
    uri: DRAFT_URI,
    description: "The user's unfinished order, what it still needs, and buttons to submit or clear it. Not for saved orders. Shown by view_draft.",
    html: orderDraftHtml,
  },
  {
    name: "Import status",
    uri: IMPORT_STATUS_URI,
    description: "How far a bulk import is, and the rows that failed. It keeps itself up to date. Shown by get_import_status.",
    html: importStatusHtml,
  },
  {
    name: "My plan",
    uri: MY_PLAN_URI,
    description: "The company's plan and how many of the month's calls are used. Nothing can be bought here. Shown by get_my_plan.",
    html: myPlanHtml,
  },
  {
    name: "Orders table",
    uri: ORDERS_TABLE_URI,
    description: "Individual orders in a table, with buttons for the next and previous page. Shown by list_orders.",
    html: ordersTableHtml,
  },
  {
    name: "Sales chart",
    uri: SALES_CHART_URI,
    description: "One bar chart of revenue, by month, product or customer. For one breakdown; the sales dashboard holds several. Shown by get_sales_summary.",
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
