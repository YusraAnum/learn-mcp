// A stand-in for Claude or ChatGPT, to look at a widget without deploying:
//   npm run preview:widgets
// It shows the built file in a sandboxed frame that may load nothing from
// outside, and answers its tool calls with made-up data. Never deployed.
// ?widget=orders-table, sales-chart, order-form or task-status picks the screen, and
// ?case=empty, error, lost, nocalls, product, customer,
// confirm (order-form, and cancelling in task-status: the server asks first),
// ask (task-status) or task (its host follows the task itself) another state.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import orderForm from "../dist/order-form.html?raw";
import ordersTable from "../dist/orders-table.html?raw";
import salesChart from "../dist/sales-chart.html?raw";
import taskStatus from "../dist/task-status.html?raw";
import type { CreateOrderOutput } from "../../src/tools/create-order-output.ts";
import type { OrderFormOutput } from "../../src/tools/order-form-output.ts";
import type { ListOrdersOutput } from "../../src/tools/orders-output.ts";
import type { ReportStatusOutput } from "../../src/tools/reports-output.ts";
import type { SalesSummaryOutput } from "../../src/tools/sales-summary-output.ts";

const query = new URLSearchParams(location.search);
const wanted = query.get("case");
const widget = query.get("widget") ?? "orders-table";
// One name is HTML on purpose: it must show as text.
const customers = ["Corner Café", "Hilltop Bakery", "Green Leaf Market", "<b>Not bold</b> Ltd", "Riverside Deli"];
const products = ["Arabica Coffee Beans 1kg", "Vanilla Syrup 750ml", "Paper Cups 12oz (pack of 50)", "Oat Milk 1L"].map((name, i) => ({ name, listPrice: 18.5 - i * 4 }));

function ordersPage(first: number, last: number, total: number): ListOrdersOutput {
  const orders = [];
  for (let n = first; n <= last; n++) {
    const customer = customers[n % customers.length];
    orders.push({ orderNumber: `ORD-${1300 - n}`, orderDate: `2026-12-${String(25 - n).padStart(2, "0")}`, customer, customerEmail: "sample@example.com", lines: (n % 4) + 1, total: 1234.5 / n });
  }
  return { orders, totalMatching: total, nextCursor: last < total ? String(last + 1) : null };
}

function sales(): SalesSummaryOutput {
  const groupBy = wanted === "product" || wanted === "customer" ? wanted : "month";
  // May has no sales, so the server would leave it out.
  const labels = {
    month: ["2025-12", ...[1, 2, 3, 4, 6, 7, 8, 9, 10, 11].map((m) => `2026-${String(m).padStart(2, "0")}`)],
    product: products.map((p) => p.name),
    customer: customers,
  }[groupBy];
  const groups = wanted === "empty" ? [] : labels.map((label, i) => ({ label, orders: 30 + i, units: 200 + i * 9, revenue: groupBy === "month" ? 8000 + ((i * 3717) % 9000) : 15250.75 / (i + 1) }));
  const add = (key: "orders" | "units" | "revenue") => groups.reduce((sum, group) => sum + group[key], 0);
  return { groupBy, from: null, to: null, groups, totalGroups: groupBy === "product" ? 30 : groups.length, grandTotal: { orders: add("orders"), units: add("units"), revenue: add("revenue") } };
}

const form: OrderFormOutput = {
  customers: customers.map((name, i) => ({ name, email: `buyer${i + 1}@example.com` })),
  totalCustomers: wanted === "empty" ? 0 : customers.length,
  products,
  totalProducts: products.length,
  draft: { customerEmail: "buyer1@example.com", orderDate: null, lines: [{ product: "Oat Milk 1L", quantity: 12 }] },
};

function savedOrder(args: { orderDate: string; lines: { product: string; quantity: number }[] }): CreateOrderOutput {
  const lines = args.lines.map(({ product, quantity }) => {
    const unitPrice = products.find((p) => p.name === product)?.listPrice ?? 1;
    return { product, quantity, unitPrice, amount: quantity * unitPrice };
  });
  return { orderNumber: "SO-2026-0453", orderDate: args.orderDate, customer: customers[0], lines, total: lines.reduce((sum, line) => sum + line.amount, 0) };
}

// A report that moves one step each time it is asked about.
let asked = 0;
let confirmed = wanted !== "ask";
let cancelled = false;
function reportNow(): ReportStatusOutput {
  const base = { runId: "0b0f3c1e-7f55-4a63-9b7e-0d3f5f1f2a11", from: "2025-07-01", to: "2026-12-25", startedAt: "2026-12-26T10:00:00Z", finished: false, question: null, error: null, report: null };
  if (cancelled) return { ...base, state: "cancelled", finished: true, currentStep: "Reading orders, page 2 of 3", error: "The person who started this report cancelled it." };
  if (!confirmed) return { ...base, state: "waiting_for_confirmation", currentStep: "Waiting for you to confirm the size", question: "This report covers more than a year: 1204 orders from 2025-07-01 to 2026-12-25. Build it?" };
  if (asked < 4 && wanted !== "task") return { ...base, state: "building", currentStep: asked === 0 ? "Starting" : `Reading orders, page ${asked} of 3` };
  const lines = (names: string[]) => names.map((label, i) => ({ label, orders: 40 - i * 7, units: 300 - i * 50, revenue: 9300.5 / (i + 1) }));
  return { ...base, state: "waiting_for_approval", currentStep: "Waiting for an admin's approval", report: { orders: 1204, units: 8411, revenue: 91340.75, byMonth: lines(["2025-07", "2025-08", "2025-09"]), topProducts: lines(products.map((p) => p.name)), topCustomers: lines(customers) } };
}

const answer = (result: object) => ({ content: [{ type: "text" as const, text: "sample" }], structuredContent: { ...result } });
const failure = { isError: true, content: [{ type: "text" as const, text: 'create_order: No product named "Gold Bars" in your company\'s catalog. Nothing was saved.' }] };

const screens = {
  "orders-table": { html: ordersTable, input: { limit: 5 }, result: () => (wanted === "empty" ? ordersPage(1, 0, 0) : ordersPage(1, 5, 12)) },
  "sales-chart": { html: salesChart, input: { groupBy: "month" }, result: sales },
  "order-form": { html: orderForm, input: {}, result: () => form },
  "task-status": { html: taskStatus, input: { from: "2025-07-01", to: "2026-12-25" }, result: reportNow },
};
const screen = screens[widget as keyof typeof screens];

const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
const log = document.querySelector("#log")!;
let theme: "light" | "dark" = "light";

const bridge = new AppBridge(
  null,
  { name: "preview", version: "1.0.0" },
  wanted === "nocalls" ? {} : { serverTools: {}, updateModelContext: { text: {} } },
  { hostContext: { theme } },
);
const asksFirst = (question: string) => ({ isError: true, content: [{ type: "text" as const, text: "nothing has been changed yet" }], structuredContent: { confirmation: { question, token: "sample-token" } } });
bridge.oncalltool = async ({ name, arguments: args }) => {
  log.textContent = `${name} ${JSON.stringify(args)}`;
  if (wanted === "confirm" && !args?.confirmationToken) {
    if (name === "create_order") return asksFirst('Save a new order for "Corner Café" (buyer1@example.com), dated 2026-12-27:\n- 12 × "Oat Milk 1L" at 6.50\nTotal 78.00. It is a real order, and no tool can delete it.');
    if (args?.decision === "cancel") return asksFirst("Cancel the sales report for 2025-07-01 to 2026-12-25. It can't be resumed, only started again.");
  }
  if (wanted === "error") return failure;
  if (wanted === "lost") throw new Error("connection lost");
  if (name === "get_report_status") return asked++, answer(reportNow());
  if (name === "continue_or_cancel_report") {
    if (args?.decision === "cancel") cancelled = true;
    else confirmed = true;
    return answer({});
  }
  if (name === "create_order") return answer(savedOrder(args as Parameters<typeof savedOrder>[0]));
  const first = Number(args?.cursor);
  return answer(ordersPage(first, Math.min(first + 4, 12), 12));
};
bridge.onupdatemodelcontext = async ({ content }) => {
  log.textContent += ` | told the model: ${JSON.stringify(content)}`;
  return {};
};
bridge.onsizechange = ({ height }) => {
  if (height) frame.style.height = `${height}px`;
};
bridge.oninitialized = async () => {
  await bridge.sendToolInput({ arguments: screen.input });
  if (wanted === "task") await new Promise((done) => setTimeout(done, 5_000));
  await bridge.sendToolResult(answer(screen.result()));
};
document.querySelector("#theme")!.addEventListener("click", () => {
  theme = theme === "light" ? "dark" : "light";
  document.body.classList.toggle("dark", theme === "dark");
  bridge.setHostContext({ theme });
});

const target = frame.contentWindow!;
await bridge.connect(new PostMessageTransport(target, target));
const rules = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">`;
frame.srcdoc = screen.html.replace("<head>", () => `<head>${rules}`);
