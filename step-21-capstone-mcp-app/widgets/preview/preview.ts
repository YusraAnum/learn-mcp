// A stand-in for Claude or ChatGPT, to look at a screen without deploying:
//   npm run preview:widgets
// It shows the built file in a sandboxed frame that may load nothing from
// outside, and answers its tool calls with made-up data. Never deployed.
// ?widget=<name> picks the screen. ?case=empty, error, lost or nocalls picks another state.
// ?width=340 shows it as narrow as a chat on a phone.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import reorderForm from "../dist/reorder-form.html?raw";
import stockTable from "../dist/stock-table.html?raw";
import type { PurchaseOrder, ReorderForm } from "../../src/tools/purchase-orders-output.ts";
import type { StockLine, StockList } from "../../src/tools/stock-output.ts";

const query = new URLSearchParams(location.search);
const wanted = query.get("case");

const line = (product: string, unit: string, stock: number, reorderLevel: number, status: StockLine["status"], pending = 0): StockLine => ({ product, unit, stock, reorderLevel, status, pending, supplier: "Sample Grocery Traders" });
// One name is HTML on purpose: it must show as text. The server sends them in this order.
const products = [
  line("Tea 500 g", "packets", -5, 10, "count_needed"),
  line("Milk 1 litre", "packets", 0, 20, "out"),
  line("Ghee 1 kg", "packets", 5, 15, "critical", -2),
  line("Sugar 1 kg", "packets", 16, 45, "low"),
  line("Cooking oil 1 litre", "bottles", 8, 20, "low"),
  line("Lentils, the red ones that are sold by weight", "kg", 11.25, 10, "near"),
  line("<b>Chips</b>", "packets", 53, 15, "ok"),
  line("Salt", "packets", 60, 10, "ok"),
];
function stock({ show, search, after }: Record<string, unknown>): StockList {
  const shop = wanted === "empty" ? products.slice(6) : products;
  const matching = shop.filter((p) => (show === "all" || p.status !== "ok") && p.product.toLowerCase().includes(String(search ?? "").toLowerCase()));
  const start = after ? 6 : 0; // pages of six, to see "Show more"
  return {
    products: matching.slice(start, start + 6),
    total: matching.length,
    counts: { low: shop.filter((p) => p.status !== "ok" && p.status !== "near").length, near: shop.filter((p) => p.status === "near").length, all: shop.length },
    nextAfter: matching.length > start + 6 ? "9|sample" : null,
  };
}

// Yusra's example. ?case=empty: a product without sales or a supplier.
function form(): ReorderForm {
  const none = wanted === "empty";
  return {
    product: "Sugar 1 kg", unit: "packets", stock: 16, reorderLevel: 45, dailySales: none ? null : 15, onOrder: 0, deliveryDays: none ? null : 2, safetyStock: none ? null : 15, days: 3, suggested: none ? null : 60,
    why: none ? "No suggestion: no sales of this product are recorded yet." : "3 days of sales (45) + safety stock (15) − 0 left when the goods arrive.",
    warning: none ? null : "This may run out before the delivery: about 14 packets of sales could be missed.",
    supplier: none ? null : "Sample Grocery Traders", suppliers: ["Sample Dairy", "Sample Grocery Traders", "<b>Snacks</b>"],
  };
}
function savedOrder(args: Record<string, unknown>): PurchaseOrder {
  const items = (args.items as { product: string; quantity: number }[]).map((i) => ({ ...i, unit: "packets", received: 0, stillToCome: 0, cancelled: 0 }));
  return { order: 7, supplier: String(args.supplier), phone: null, status: "waiting", orderedOn: "2027-01-01", expectedOn: null, receivedOn: null, createdBy: "Sample", decidedBy: null, closedBy: null, items };
}

const screens = {
  "reorder-form": { html: reorderForm, input: { product: "sugar" }, result: form },
  "stock-table": { html: stockTable, input: {}, result: stock },
};
const screen = screens[(query.get("widget") ?? "stock-table") as keyof typeof screens];
const answer = (result: object) => ({ content: [{ type: "text" as const, text: "sample" }], structuredContent: { ...result } });

const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
frame.style.maxWidth = `${Number(query.get("width")) || 9999}px`;
const log = document.querySelector("#log")!;
let theme: "light" | "dark" = "light";
const bridge = new AppBridge(null, { name: "preview", version: "1.0.0" }, wanted === "nocalls" ? {} : { serverTools: {}, updateModelContext: { text: {} } }, { hostContext: { theme } });
bridge.oncalltool = async ({ name, arguments: args }) => {
  log.textContent = `${name} ${JSON.stringify(args)}`;
  if (wanted === "error") return { isError: true, content: [{ type: "text" as const, text: `${name}: The stock database did not answer in time. It may be waking up; try again in a few seconds.` }] };
  if (wanted === "lost") throw new Error("connection lost");
  if (name === "create_purchase_order") return answer(savedOrder(args ?? {}));
  return answer(screen.result(args ?? {}));
};
bridge.onupdatemodelcontext = async () => ({});
bridge.onsizechange = ({ height }) => {
  if (height) frame.style.height = `${height}px`;
};
bridge.oninitialized = async () => {
  await bridge.sendToolInput({ arguments: screen.input });
  await bridge.sendToolResult(answer(screen.result(screen.input)));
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
