// Checks one row of an import and turns it into an order, or says why not.
// The reasons are read by a person fixing a spreadsheet, so each names the
// value and what was expected.
import { z } from "zod";
import { COLUMNS, type CsvRow } from "./csv";

export interface ImportOrder {
  row: number;
  orderDate: string;
  email: string;
  product: string;
  quantity: number;
  unitPrice: number;
}
export interface RowFailure {
  row: number;
  reason: string;
}

const MAX_QUANTITY = 100_000;
const EARLIEST = "1990-01-01";
const isoDate = z.iso.date();
const email = z.email().max(254);

/** A value from the file, safe to repeat: short, on one line, in quotes. */
export function quote(value: string): string {
  return JSON.stringify(value.length > 60 ? `${value.slice(0, 60)}…` : value);
}

export function checkRow({ row, cells }: CsvRow, today: string): ImportOrder | RowFailure {
  if (cells.length !== COLUMNS.length) return { row, reason: `The row has ${cells.length} columns instead of ${COLUMNS.length}.` };
  const [orderDate, customerEmail, product, quantity, unitPrice] = cells;
  const problems: string[] = [];

  if (!isoDate.safeParse(orderDate).success) problems.push(`order_date ${quote(orderDate)} is not a date like 2025-03-31.`);
  else if (orderDate > today) problems.push(`order_date ${quote(orderDate)} is in the future.`);
  else if (orderDate < EARLIEST) problems.push(`order_date ${quote(orderDate)} is before ${EARLIEST}.`);

  if (!email.safeParse(customerEmail).success) problems.push(`customer_email ${quote(customerEmail)} is not an email address.`);
  if (product === "" || product.length > 100) problems.push("product must be 1 to 100 characters.");
  // Postgres refuses some of these, and that error would fail the whole message, good rows included.
  else if (/\p{Cc}/u.test(product)) problems.push(`product ${quote(product)} contains a hidden control character.`);
  if (!/^\d{1,6}$/.test(quantity) || Number(quantity) < 1 || Number(quantity) > MAX_QUANTITY) problems.push(`quantity ${quote(quantity)} is not a whole number from 1 to ${MAX_QUANTITY}.`);
  // Plain digits only: "1,200.50" or "$20" could be misread, and a wrong price is worse than a failed row.
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(unitPrice)) problems.push(`unit_price ${quote(unitPrice)} is not a price like 18.50.`);

  if (problems.length > 0) return { row, reason: problems.join(" ").slice(0, 1000) }; // the column's limit
  return { row, orderDate, email: customerEmail.toLowerCase(), product, quantity: Number(quantity), unitPrice: Number(unitPrice) };
}
