// The screen for list_orders: one page of orders, with buttons to move between
// pages. "Next" calls list_orders again through the host, so the server checks
// the user, the company and the role again, exactly as when the model calls it.
import { useState } from "react";
import type { ListOrdersOutput } from "../../src/tools/orders-output.ts";
import { useToolApp } from "../shared/use-tool-app.ts";

const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function OrdersTable() {
  const { input, data, error, canCallTools, callTool } = useToolApp<ListOrdersOutput>("stockroom-orders-table");
  // Pages fetched by the buttons. The first page is the tool's own result.
  const [morePages, setMorePages] = useState<ListOrdersOutput[]>([]);
  const [current, setCurrent] = useState(0);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  if (error) return <p className="widget error" role="alert">{error}</p>;
  if (!data) return <p className="widget muted" role="status">Loading orders…</p>;

  const pages = [data, ...morePages];
  const page = pages[current];
  if (page.totalMatching === 0) return <p className="widget muted">No orders match.</p>;

  const isLast = current === pages.length - 1;

  async function next() {
    if (!isLast) return setCurrent(current + 1);
    setLoading(true);
    setPageError(null);
    try {
      // The same filters the model used: a cursor belongs to its filters.
      const fetched = await callTool<ListOrdersOutput>("list_orders", { ...input, cursor: page.nextCursor });
      setMorePages([...morePages, fetched]);
      setCurrent(current + 1);
    } catch (reason) {
      setPageError(reason instanceof Error ? reason.message : "The next page didn't load. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const hasNext = !isLast || page.nextCursor !== null;

  return (
    <main className="widget">
      <div className="scroll">
        <table aria-busy={loading}>
          <caption>Orders</caption>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Date</th>
              <th scope="col">Customer</th>
              <th scope="col" className="number optional">Lines</th>
              <th scope="col" className="number">Total</th>
            </tr>
          </thead>
          <tbody>
            {page.orders.map((order) => (
              <tr key={order.orderNumber}>
                <td className="nowrap">{order.orderNumber}</td>
                <td className="nowrap">{order.orderDate}</td>
                <td>{order.customer}</td>
                <td className="number optional">{order.lines}</td>
                <td className="number">{money.format(order.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="footer">
        <span className="muted" role="status">
          {loading ? "Loading…" : `${page.orders.length} of ${page.totalMatching} matching orders`}
        </span>
        {canCallTools && (hasNext || current > 0) && (
          <span className="buttons">
            <button type="button" onClick={() => setCurrent(current - 1)} disabled={loading || current === 0}>Previous</button>
            <button type="button" onClick={next} disabled={loading || !hasNext}>Next</button>
          </span>
        )}
      </div>
      {pageError && <p className="error" role="alert">{pageError}</p>}
    </main>
  );
}
