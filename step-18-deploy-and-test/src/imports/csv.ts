// Reads the CSV of a bulk import. It checks only what concerns the whole file
// (size, header, quotes). Each row is checked later, by the queue consumer
// (rows.ts), so one bad row never stops the others.
import { ToolInputError } from "../tools/errors";

export const COLUMNS = ["order_date", "customer_email", "product", "quantity", "unit_price"] as const;
export const HEADER = COLUMNS.join(",");
export const MAX_ROWS = 500;
// The CSV travels through the model as text, and 50 rows must fit one queue
// message (128 KB). 60 KB in total keeps every message far below that.
export const MAX_BYTES = 60_000;

/** One data row. `row` is its row in the file (the header is row 1), so a person can find it in their spreadsheet. */
export interface CsvRow {
  row: number;
  /** In the order of COLUMNS, or as they came if there are too few or too many. */
  cells: string[];
}

export function readImportCsv(csv: string): CsvRow[] {
  const bytes = new TextEncoder().encode(csv).length;
  if (bytes > MAX_BYTES) throw new ToolInputError(`The CSV is ${bytes} bytes, and one import can have at most ${MAX_BYTES}. Split it into smaller files, each with the header. Nothing was imported.`);

  const [header, ...records] = parseCsv(csv);
  const names = (header ?? []).map((name) => name.trim().toLowerCase());
  const order = COLUMNS.map((column) => names.indexOf(column));
  if (names.length !== COLUMNS.length || order.includes(-1)) {
    throw new ToolInputError(`The first row must be the header, with exactly these columns separated by commas: ${HEADER}. Nothing was imported.`);
  }

  const rows = records
    .map((cells, i) => ({ row: i + 2, cells: cells.map((cell) => cell.trim()) }))
    .filter(({ cells }) => cells.some((cell) => cell !== "")) // blank lines, which still count as rows in a spreadsheet
    .map(({ row, cells }) => ({ row, cells: cells.length === COLUMNS.length ? order.map((i) => cells[i]) : cells }));
  if (rows.length === 0) throw new ToolInputError("The CSV has a header but no rows. Nothing was imported.");
  if (rows.length > MAX_ROWS) throw new ToolInputError(`The CSV has ${rows.length} rows, and one import can have at most ${MAX_ROWS}. Split it into smaller files, each with the header. Nothing was imported.`);
  return rows;
}

/** Splits CSV text into records: commas, "quoted, cells", doubled "" quotes, any line ending. */
export function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let quoted = false;
  const endCell = () => {
    record.push(cell);
    cell = "";
  };
  const endRecord = () => {
    endCell();
    records.push(record);
    record = [];
  };
  for (let i = text.startsWith("\uFEFF") ? 1 : 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (char === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (char === ",") endCell();
    else if (char === "\n") endRecord();
    else if (char === "\r") {
      if (text[i + 1] !== "\n") endRecord();
    } else cell += char;
  }
  if (quoted) throw new ToolInputError(`A quote (") is opened in the CSV and never closed, in the record that starts at row ${records.length + 1}. Nothing was imported.`);
  if (cell !== "" || record.length > 0) endRecord();
  return records;
}
