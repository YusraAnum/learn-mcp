// The screen for get_low_stock_products: what to do something about, the most
// urgent first (NOTES.md, decision 13). One card for each product, because a
// phone has no room for a table. A tap on a card opens its details.
//
// Searching and "show all" call the same tool again through the host, so the
// server checks the user and the company again, and it alone decides the order.
import { useState } from "react";
import type { StockLine, StockList } from "../../src/tools/stock-output.ts";
import { Footer } from "../library/Form.tsx";
import { ordered, quantity } from "../library/format.ts";
import { Message, Screen } from "../library/Screen.tsx";
import { useToolApp } from "../library/use-tool-app.ts";

// A word for every status, so nobody has to tell colours apart.
const STATUS: Record<StockLine["status"], { word: string; tone: string }> = {
  count_needed: { word: "Count needed", tone: "urgent" },
  out: { word: "Out of stock", tone: "urgent" },
  critical: { word: "Critical", tone: "urgent" },
  low: { word: "Low", tone: "warning" },
  near: { word: "Getting low", tone: "calm" },
  ok: { word: "OK", tone: "calm" },
};
const count = (n: number) => `${n} ${n === 1 ? "product" : "products"}`;

function Product({ line }: { line: StockLine }) {
  const { word, tone } = STATUS[line.status];
  return (
    <li>
      <details className="product">
        <summary>
          <span className="name">{line.product}</span>
          <span className={`status ${tone}`}>{word}</span>
          <span><strong className="left">{quantity(line.stock)}</strong> {line.unit}</span>
          <span className="reorder muted">Reorder at {quantity(line.reorderLevel)}</span>
          {line.openOrders.map((o) => <span className="ordered muted" key={o.order}>{ordered(o, line.unit)}</span>)}
        </summary>
        <div className="more muted">
          {line.status === "count_needed" && <p>More was sold than the record had. Count the shelf.</p>}
          <p>Usual supplier: {line.supplier ?? "none"}</p>
          {line.pending !== 0 && <p>Waiting for approval: {line.pending > 0 ? "+" : ""}{quantity(line.pending)} {line.unit}</p>}
        </div>
      </details>
    </li>
  );
}

export function StockTable() {
  const { input, data, error, canCallTools, callTool } = useToolApp<StockList>("stockroom-stock-table");
  // What the user asked for here. Until then, the tool's own result.
  const [found, setFound] = useState<{ list: StockList; asked: Record<string, unknown> } | null>(null);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Loading stock…</Message>;

  const { list, asked } = found ?? { list: data, asked: input };
  const { low, near, all } = list.counts;
  const showsAll = asked.show === "all";

  async function load(next: Record<string, unknown>, before: StockLine[] = []) {
    setLoading(true);
    setProblem(null);
    try {
      const answer = await callTool<StockList>("get_low_stock_products", next);
      const { after: _after, ...rest } = next;
      setFound({ list: { ...answer, products: [...before, ...answer.products] }, asked: rest });
    } catch (reason) {
      setProblem(reason instanceof Error ? reason.message : "The stock didn't load. Please try again.");
    } finally {
      setLoading(false);
    }
  }
  function search() {
    // A name is looked for in the whole shop, not only among the low ones.
    void load(text.trim() ? { show: "all", search: text.trim() } : { show: "low" });
  }

  return (
    <Screen title={low === 0 ? "Nothing is low" : `Low stock: ${count(low)}`} note={near > 0 ? `${count(near)} getting low` : undefined}>
      {canCallTools && (
        // Not a <form>: the frame a screen runs in may block forms, and then nothing happens.
        <div className="search" role="search">
          <input type="search" aria-label="Product name" placeholder="Find a product" maxLength={100} value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => event.key === "Enter" && !loading && search()} />
          <button type="button" disabled={loading} onClick={search}>Search</button>
        </div>
      )}
      {typeof asked.search === "string" && <p className="note muted">{count(list.total)} with “{asked.search}” in the name</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
      <ul className="products" aria-busy={loading}>
        {list.products.map((line) => <Product key={line.product} line={line} />)}
      </ul>
      <Footer note={loading ? "Loading…" : list.nextAfter !== null ? `${list.products.length} of ${list.total}` : undefined}>
        {canCallTools && (
          <>
            {list.nextAfter !== null && <button type="button" disabled={loading} onClick={() => load({ ...asked, after: list.nextAfter }, list.products)}>Show more</button>}
            <button type="button" disabled={loading} onClick={() => { setText(""); void load({ show: showsAll ? "low" : "all" }); }}>{showsAll ? "Only low stock" : `All ${count(all)}`}</button>
          </>
        )}
      </Footer>
    </Screen>
  );
}
