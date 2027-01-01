// When a late delivery is brought up (NOTES.md, decision 22): the morning after
// the expected day, then every second day until everything came or the rest was cancelled.
export const DAYS_BETWEEN = 2;
/** The first reminder and the repeats: about a year. Then something else is wrong than a slow supplier. */
export const MAX_MORNINGS = 180;

/** Morning 0 is the day after the expected day. 9 o'clock in Pakistan, which has no summer time. */
export function morning(expectedOn: string, n: number): Date {
  const at = new Date(`${expectedOn}T09:00:00+05:00`);
  at.setUTCDate(at.getUTCDate() + 1 + n * DAYS_BETWEEN);
  return at;
}
