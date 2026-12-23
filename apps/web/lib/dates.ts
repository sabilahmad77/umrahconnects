/** Today's date in Saudi Arabia as YYYY-MM-DD, the day the server works with. */
export function saudiToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/*
 * Every screen writes a date the same way, "23 Dec 2026", whatever the
 * browser's language: 12/11/2026 is a different day to different readers.
 */
const DAY = { day: 'numeric', month: 'short', year: 'numeric' } as const;

/** Shows a stored calendar day (a birthday, a departure) as that same day in every time zone. */
export function calendarDate(day: string | Date): string {
  return new Date(day).toLocaleDateString('en-GB', { ...DAY, timeZone: 'UTC' });
}

/** The day something happened, in the reader's own time zone. */
export function momentDate(at: string | number | Date): string {
  return new Date(at).toLocaleDateString('en-GB', DAY);
}

/** The day and time something happened, in the reader's own time zone. */
export function momentDateTime(at: string | number | Date): string {
  return new Date(at).toLocaleString('en-GB', { ...DAY, hour: '2-digit', minute: '2-digit' });
}
