// The screen for list_orders: one page of orders, with buttons to move between
// pages. "Next" calls list_orders again through the host, so the server checks
// the user, the company and the role again, exactly as when the model calls it.
import { useState } from "react";
import type { ListOrdersOutput } from "../../src/tools/orders-output.ts";
import { DataTable, type Column } from "../library/DataTable.tsx";
import { Footer } from "../library/Form.tsx";
import { money } from "../library/format.ts";
import { Message, Screen } from "../library/Screen.tsx";
import { useToolApp } from "../library/use-tool-app.ts";

const COLUMNS: Column<ListOrdersOutput["orders"][number]>[] = [
  { title: "Order", cell: (order) => order.orderNumber, nowrap: true },
  { title: "Date", cell: (order) => order.orderDate, nowrap: true },
  { title: "Customer", cell: (order) => order.customer },
  { title: "Lines", cell: (order) => order.lines, number: true, optional: true },
  { title: "Total", cell: (order) => money(order.total), number: true },
];

export function OrdersTable() {
  const { input, data, error, canCallTools, callTool } = useToolApp<ListOrdersOutput>("stockroom-orders-table");
  // Pages fetched by the buttons. The first page is the tool's own result.
  const [morePages, setMorePages] = useState<ListOrdersOutput[]>([]);
  const [current, setCurrent] = useState(0);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Loading orders…</Message>;

  const pages = [data, ...morePages];
  const page = pages[current];
  if (page.totalMatching === 0) return <Message>No orders match.</Message>;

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
    <Screen title="Orders">
      <DataTable columns={COLUMNS} rows={page.orders} rowKey={(order) => order.orderNumber} busy={loading} />
      <Footer note={loading ? "Loading…" : `${page.orders.length} of ${page.totalMatching} matching orders`}>
        {canCallTools && (hasNext || current > 0) && (
          <>
            <button type="button" onClick={() => setCurrent(current - 1)} disabled={loading || current === 0}>Previous</button>
            <button type="button" onClick={next} disabled={loading || !hasNext}>Next</button>
          </>
        )}
      </Footer>
      {pageError && <p className="error" role="alert">{pageError}</p>}
    </Screen>
  );
}
