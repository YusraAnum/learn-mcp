// How numbers and months are written, the same on every screen.
const twoPlaces = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const noPlaces = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const upToThree = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const short = new Intl.NumberFormat("en-US", { notation: "compact" });

export const money = (amount: number) => twoPlaces.format(amount);
export const whole = (amount: number) => noPlaces.format(amount);
/** A stock quantity: 16, 2.5 or -5. */
export const quantity = (amount: number) => upToThree.format(amount);
export const compact = (amount: number) => short.format(amount);

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-03" as "Mar 2026". */
export function monthName(label: string): string {
  const [year, month] = label.split("-");
  return `${MONTHS[Number(month) - 1]} ${year}`;
}

/** "2026-03-31" as "31 Mar 2026". */
export function dayName(date: string): string {
  return `${Number(date.slice(8, 10))} ${monthName(date.slice(0, 7))}`;
}

/** The change from one number to another, in words that need no colour. */
export function change(now: number, before: number): string {
  if (before === 0) return now === 0 ? "no change" : "none before";
  const percent = ((now - before) / before) * 100;
  if (Math.abs(percent) < 0.05) return "no change";
  return `${percent > 0 ? "▲" : "▼"} ${Math.abs(percent).toFixed(1)}%`;
}

/** What is already ordered, so that nobody orders it twice. */
export const ordered = (o: { order: number; quantity: number; waiting: boolean }, unit: string) => `${quantity(o.quantity)} ${unit} ${o.waiting ? "wait for approval in" : "on the way in"} order ${o.order}`;
