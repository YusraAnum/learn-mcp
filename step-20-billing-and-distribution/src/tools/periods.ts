// Dates as the sales tools count them: calendar days and months in UTC, written
// YYYY-MM-DD and YYYY-MM, which also sort correctly as text.
export const todayUtc = () => new Date().toISOString().slice(0, 10);

const DAY = 86_400_000;
const time = (date: string) => Date.parse(`${date}T00:00:00Z`);
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The month `by` months after this one: addMonths("2026-12", 1) is "2027-01". */
export function addMonths(month: string, by: number): string {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7);
}

export const firstDay = (month: string) => `${month}-01`;
export const lastDay = (month: string) => dateOf(time(firstDay(addMonths(month, 1))) - DAY);

/** Every month that the period touches, oldest first. */
export function monthsIn(from: string, to: string): string[] {
  const months = [];
  for (let month = from.slice(0, 7); month <= to.slice(0, 7); month = addMonths(month, 1)) months.push(month);
  return months;
}

/**
 * The period just before, to compare with. For whole calendar months it is the
 * same number of whole months, so a quarter is compared with a quarter, although
 * they differ in days. Otherwise it is the same number of days.
 */
export function periodBefore(from: string, to: string): { from: string; to: string } {
  const before = dateOf(time(from) - DAY);
  const whole = from.endsWith("-01") && to === lastDay(to.slice(0, 7));
  if (whole) return { from: firstDay(addMonths(from.slice(0, 7), -monthsIn(from, to).length)), to: before };
  return { from: dateOf(time(from) - DAY - (time(to) - time(from))), to: before };
}
