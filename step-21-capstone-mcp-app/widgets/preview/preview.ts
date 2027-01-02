// A stand-in for Claude or ChatGPT, to look at a screen without deploying:
//   npm run preview:widgets
// It shows the built file in a sandboxed frame that may load nothing from
// outside, and answers its tool calls with made-up data. Never deployed.
// ?widget=<name> picks the screen. ?case=empty, error, lost or nocalls picks another state,
// and for the order card also member, taken or partial.
// ?width=340 shows it as narrow as a chat on a phone.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import confirmCard from "../dist/confirm-card.html?raw";
import orderCard from "../dist/order-card.html?raw";
import reorderForm from "../dist/reorder-form.html?raw";
import stockTable from "../dist/stock-table.html?raw";
import week from "../dist/week.html?raw";
import type { OrderCard, PurchaseOrder, ReorderForm } from "../../src/tools/purchase-orders-output.ts";
import type { StockLine, StockList } from "../../src/tools/stock-output.ts";
import type { Week } from "../../src/tools/week-output.ts";

const query = new URLSearchParams(location.search);
const wanted = query.get("case");

const line = (product: string, unit: string, stock: number, reorderLevel: number, status: StockLine["status"], pending = 0, openOrders: StockLine["openOrders"] = []): StockLine => ({ product, unit, stock, reorderLevel, status, pending, openOrders, supplier: "Sample Grocery Traders" });
// One name is HTML on purpose: it must show as text. The server sends them in this order.
const products = [
  line("Tea 500 g", "packets", -5, 10, "count_needed"),
  line("Milk 1 litre", "packets", 0, 20, "out", 0, [{ order: 101, quantity: 40, waiting: true }]),
  line("Ghee 1 kg", "packets", 5, 15, "critical", -2),
  line("Sugar 1 kg", "packets", 16, 45, "low", 0, [{ order: 100, quantity: 32, waiting: false }]),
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
    product: "Sugar 1 kg", unit: "packets", stock: 16, reorderLevel: 45, dailySales: none ? null : 15, onOrder: 0, deliveryDays: none ? null : 2, days: none ? 3 : 5, suggested: none ? null : 75,
    why: none ? "No suggestion: no sales of this product are recorded yet." : "5 days of sales (75: 2 days of delivery + 3 spare) − 0 left when the goods arrive.",
    warning: none ? null : "This may run out before the delivery: about 14 packets of sales could be missed.",
    supplier: none ? null : "Sample Grocery Traders", suppliers: ["Sample Dairy", "Sample Grocery Traders", "<b>Snacks</b>"],
  };
}
function savedOrder(args: Record<string, unknown>): PurchaseOrder {
  const items = (args.items as { product: string; quantity: number }[]).map((i) => ({ ...i, unit: "packets", received: 0, stillToCome: 0, cancelled: 0 }));
  return { order: 7, supplier: String(args.supplier), phone: null, status: "waiting", orderedOn: "2027-01-01", expectedOn: null, receivedOn: null, createdBy: "Sample", decidedBy: null, closedBy: null, items };
}

// Order 101, Yusra's example. It remembers the decision, like the server.
let decided: "approved" | "rejected" | null = null;
function card(): OrderCard {
  const partial = wanted === "partial";
  const status = partial ? "partially_received" : (decided ?? "waiting");
  const item = { product: "Sugar 1 kg", unit: "packets", quantity: 60, received: partial ? 58 : 0, stillToCome: partial ? 2 : 0, cancelled: 0, stock: 16, reorderLevel: 45, dailySales: 15 };
  return {
    order: 101, supplier: "Sample Grocery Traders", phone: "0300 0000000", status, orderedOn: "2027-01-01", expectedOn: partial || decided === "approved" ? "2027-01-03" : null, receivedOn: null,
    createdBy: "Sample Helper", decidedBy: null, closedBy: null, items: [item], likelyOn: status === "waiting" ? "2027-01-03" : null, canDecide: status === "waiting" && wanted !== "member",
    history: [
      { event: "written", by: "Sample Helper", at: "2027-01-01", goods: [] },
      ...(status === "waiting" ? [] : [{ event: decided ?? ("approved" as const), by: "Sample Manager", at: "2027-01-01 14:05", goods: [] }]),
      ...(partial ? [{ event: "received" as const, by: "Sample Helper", at: "2027-01-03 10:30", goods: [{ product: "Sugar 1 kg", unit: "packets", quantity: 58 }] }] : []),
    ],
  };
}
function decide({ decision, expectedOn, confirmationToken }: Record<string, unknown>) {
  const refuse = (text: string, structuredContent?: object) => ({ isError: true, content: [{ type: "text" as const, text }], structuredContent: structuredContent && { ...structuredContent } });
  if (wanted === "taken" && confirmationToken) decided = "rejected";
  if (decided) return refuse(`approve_purchase_order: Order 101 is already ${decided}. Nothing was changed.`);
  const end = decision === "approve" ? `Expected on ${expectedOn}. The server doesn't contact the supplier: you still have to phone.` : "A rejected order can't be approved later.";
  if (!confirmationToken) return asks("approve_purchase_order", { order: 101, decision, expectedOn }, `Do you really want to ${decision} this order?\nOrder 101 to "Sample Grocery Traders" ("0300 0000000"): waiting, written 2027-01-01\n- 60 packets of "Sugar 1 kg"\n${end}`);
  decided = decision === "approve" ? "approved" : "rejected";
  return answer(card());
}

// Yusra's examples. ?case=empty: a shop on its first day.
function dashboard(): Week {
  const none = wanted === "empty";
  const sold = (product: string, unit: string, quantity: number, before: number, stock: number, daysLeft: number | null) => ({ product, unit, quantity, before, stock, daysLeft });
  const sugar = { product: "Sugar 1 kg", unit: "packets" };
  return {
    from: "2026-12-26", to: "2027-01-01",
    sales: none ? { daysRecorded: 0, daysRecordedBefore: 0, products: [], more: 0 } : {
      daysRecorded: 6, daysRecordedBefore: 7, more: 0,
      products: [sold("Sugar 1 kg", "packets", 100, 90, 16, 0), sold("Ghee 1 kg", "packets", 40, 45, 5, 0), sold("Cooking oil 1 litre", "bottles", 31, 31, 8, 1), sold("Lentils, the red ones that are sold by weight", "kg", 12.5, 9, 11.25, 5), sold("<b>Chips</b>", "packets", 0, 6, 53, null)],
    },
    low: { products: none ? [] : products.slice(0, 6), counts: none ? { low: 0, near: 0, all: 0 } : { low: 5, near: 1, all: 8 } },
    goods: none ? { received: [], damaged: [], pending: [], morePending: false } : {
      received: [{ ...sugar, quantity: 28, supplier: "Sample Grocery Traders" }, { product: "Milk 1 litre", unit: "packets", quantity: 20, supplier: null }],
      damaged: [{ product: "Milk 1 litre", unit: "packets", quantity: 3 }],
      pending: [{ request: 4, product: "Ghee 1 kg", unit: "packets", kind: "damaged", change: -2, date: "2027-01-01", reason: "The packets got wet", status: "pending", requestedBy: "Sample Helper", decidedBy: null }],
      morePending: false,
    },
    orders: none ? { counts: { waiting: 0, approved: 0, partiallyReceived: 0, late: 0 }, open: [] } : {
      counts: { waiting: 1, approved: 0, partiallyReceived: 1, late: 1 },
      open: [
        { order: 100, supplier: "Sample Grocery Traders", phone: "0300 0000000", status: "partially_received", expectedOn: "2026-12-30", late: true, items: [{ ...sugar, quantity: 60, received: 28, stillToCome: 32 }] },
        { order: 101, supplier: "Sample Dairy", phone: null, status: "waiting", expectedOn: null, late: false, items: [{ product: "Milk 1 litre", unit: "packets", quantity: 40, received: 0, stillToCome: 0 }] },
      ],
    },
  };
}

// 40 for 14 is Yusra's example of what the AI can mishear. ?case=used: the card was already used.
const sales = () => asks("record_daily_sales", { sales: [{ product: "Sugar 1 kg", quantity: 40 }] }, 'Record these sales for today, 2027-01-01:\n- 40 packets of "Sugar 1 kg" (52 now, 12 after)\n- 3 packets of "<b>Ghee</b> 1 kg" (28 now, 25 after)');

const screens = {
  "confirm-card": { html: confirmCard, input: {}, result: sales },
  week: { html: week, input: {}, result: dashboard },
  "order-card": { html: orderCard, input: { order: 101 }, result: card },
  "reorder-form": { html: reorderForm, input: { product: "sugar" }, result: form },
  "stock-table": { html: stockTable, input: {}, result: stock },
};
const screen = screens[(query.get("widget") ?? "stock-table") as keyof typeof screens];
/** The card's question, as the server sends it: for the screen only. */
function asks(tool: string, args: object, question: string) {
  return { content: [{ type: "text" as const, text: "asked" }], structuredContent: { waitingForUser: question }, _meta: { confirmation: { tool, args, question, token: "sample" } } };
}
const answer = (result: object) => "_meta" in result ? (result as ReturnType<typeof asks>) : ({ content: [{ type: "text" as const, text: "sample" }], structuredContent: { ...result } });

const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
frame.style.maxWidth = `${Number(query.get("width")) || 9999}px`;
const log = document.querySelector("#log")!;
let theme: "light" | "dark" = "light";
const bridge = new AppBridge(null, { name: "preview", version: "1.0.0" }, wanted === "nocalls" ? {} : { serverTools: {}, updateModelContext: { text: {} } }, { hostContext: { theme } });
bridge.oncalltool = async ({ name, arguments: args }) => {
  log.textContent = `${name} ${JSON.stringify(args)}`;
  if (wanted === "error") return { isError: true, content: [{ type: "text" as const, text: `${name}: The stock database did not answer in time. It may be waking up; try again in a few seconds.` }] };
  if (wanted === "lost") throw new Error("connection lost");
  if (name === "create_purchase_order") {
    const question = 'Already ordered, and not here yet:\n- 60 packets of "Sugar 1 kg" in order 101 to "Sample Grocery Traders": waiting for approval\nDo you still want to write a new order to "Sample Grocery Traders"?\n- 30 packets of "Sugar 1 kg"\nThe new order comes on top of that. It waits for a manager\'s approval.';
    return wanted === "double" && !args?.confirmationToken ? asks(name, args ?? {}, question) : answer(savedOrder(args ?? {}));
  }
  if (name === "record_daily_sales") {
    if (wanted === "used") return { isError: true, content: [{ type: "text" as const, text: "record_daily_sales: This confirmation was already used. Nothing was changed by this call." }] };
    return answer({ entries: [] });
  }
  if (name === "approve_purchase_order") return decide(args ?? {});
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
