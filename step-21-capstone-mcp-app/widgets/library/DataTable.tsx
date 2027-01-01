// Records in rows. Wide tables scroll inside their own box, never the chat.
import type { ReactNode } from "react";

export interface Column<Row> {
  title: string;
  cell: (row: Row) => ReactNode;
  /** Right-aligned, with digits that line up. */
  number?: boolean;
  /** Never broken over two lines: a date, an order number. */
  nowrap?: boolean;
  /** Left out on a phone. */
  optional?: boolean;
}

export function DataTable<Row>({ title, columns, rows, rowKey, busy }: { title?: string; columns: Column<Row>[]; rows: Row[]; rowKey: (row: Row, index: number) => string; busy?: boolean }) {
  const style = ({ number, nowrap, optional }: Column<Row>) => [number && "number", nowrap && "nowrap", optional && "optional"].filter(Boolean).join(" ") || undefined;
  return (
    <div className="scroll">
      <table aria-busy={busy}>
        {title && <caption>{title}</caption>}
        <thead>
          <tr>
            {columns.map((column) => <th key={column.title} scope="col" className={style(column)}>{column.title}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={rowKey(row, index)}>
              {columns.map((column) => <td key={column.title} className={style(column)}>{column.cell(row)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
