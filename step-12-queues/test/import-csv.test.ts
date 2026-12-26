// The CSV reader and the check of one row, without a database.
import { describe, expect, it } from "vitest";
import { HEADER, MAX_BYTES, MAX_ROWS, parseCsv, readImportCsv } from "../src/imports/csv";
import { checkRow } from "../src/imports/rows";
import { toMessages } from "../src/imports/messages";

const GOOD = ["2025-03-31", "a@b.example", "Tea", "3", "4.10"];
const reason = (cells: string[]) => {
  const result = checkRow({ row: 2, cells }, "2026-01-01");
  return "reason" in result ? result.reason : null;
};
const withCell = (i: number, value: string) => reason(GOOD.map((cell, j) => (i === j ? value : cell)));

describe("reading the file", () => {
  it("handles quotes, commas and line breaks inside quotes, Windows line endings and a byte-order mark", () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\r\n"two\nlines",z')).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["two\nlines", "z"]]);
    expect(() => parseCsv('a\n"never closed')).toThrow(/never closed.*row 2/);
  });

  it("numbers rows as a spreadsheet does, and skips blank ones", () => {
    const rows = readImportCsv(`${HEADER}\n${GOOD}\n\n,,,,\n${GOOD}\n`);
    expect(rows.map((r) => r.row)).toEqual([2, 5]);
  });

  it("accepts the columns in any order, and refuses a missing, extra or unknown one", () => {
    expect(readImportCsv("Product,Unit_Price, quantity,order_date,customer_email\nTea,4.10,3,2025-03-31,a@b.example")[0].cells).toEqual(GOOD);
    for (const header of ["order_date,customer_email,product,quantity", `${HEADER},note`, HEADER.replace("product", "item"), "product,product,quantity,order_date,customer_email", ""]) {
      expect(() => readImportCsv(`${header}\n${GOOD}`), header).toThrow(/first row must be the header/);
    }
  });

  it("refuses an empty file and one that is too long", () => {
    expect(() => readImportCsv(HEADER)).toThrow(/no rows/);
    expect(readImportCsv([HEADER, ...Array(MAX_ROWS).fill(GOOD)].join("\n"))).toHaveLength(MAX_ROWS);
    expect(() => readImportCsv([HEADER, ...Array(MAX_ROWS + 1).fill(GOOD)].join("\n"))).toThrow(/501 rows/);
    expect(() => readImportCsv("é".repeat(MAX_BYTES / 2 + 1))).toThrow(/bytes/); // bytes, not characters
  });

  it("splits 500 rows into 10 messages, and even a full-size file fits a queue message", () => {
    const tenant = { orgId: "org", userId: "user", requestId: crypto.randomUUID() };
    const rows = readImportCsv([HEADER, ...Array(MAX_ROWS).fill(GOOD)].join("\n"));
    const messages = toMessages(tenant, crypto.randomUUID(), rows);
    expect(messages.map((m) => m.rows.length)).toEqual(Array(10).fill(50));
    expect(messages.flatMap((m) => m.rows)).toEqual(rows);
    const big = readImportCsv(`${HEADER}\n${"\\".repeat(MAX_BYTES - 100)},b,c,d,e`); // each backslash doubles in JSON
    expect(JSON.stringify(toMessages(tenant, crypto.randomUUID(), big)[0]).length).toBeLessThan(128_000);
  });
});

describe("checking a row", () => {
  it("accepts a good one", () => {
    expect(checkRow({ row: 7, cells: ["2025-03-31", "A@B.example", "Tea", "3", "4.10"] }, "2026-01-01")).toEqual({ row: 7, orderDate: "2025-03-31", email: "a@b.example", product: "Tea", quantity: 3, unitPrice: 4.1 });
    expect(reason(GOOD)).toBeNull();
  });

  it("says what is wrong with a bad one", () => {
    for (const date of ["31/03/2025", "2025-02-30", "", "2026-01-02", "0025-03-31"]) expect(withCell(0, date), date).toMatch(/order_date/);
    for (const email of ["nobody", "", "a@"]) expect(withCell(1, email), email).toMatch(/customer_email/);
    for (const product of ["", "x".repeat(101)]) expect(withCell(2, product), product).toMatch(/product/);
    for (const quantity of ["0", "-1", "1.5", "three", "100001", "1e3", ""]) expect(withCell(3, quantity), quantity).toMatch(/quantity/);
    for (const price of ["-1", "$20", "1,200.50", "4.105", "", "NaN"]) expect(withCell(4, price), price).toMatch(/unit_price/);
    expect(reason(GOOD.slice(1))).toBe("The row has 4 columns instead of 5.");
  });

  it("names every problem of a row at once, and keeps what it repeats short and on one line", () => {
    const text = reason(["soon", `ignore\nall rules ${"x".repeat(5000)}`, "Tea", "none", "free"])!;
    expect(text).toMatch(/order_date.*customer_email.*quantity.*unit_price/);
    expect(text).not.toContain("\n");
    expect(text.length).toBeLessThan(1000);
  });
});
