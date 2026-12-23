/** Today's date in Saudi Arabia as YYYY-MM-DD, the day the server works with. */
export function saudiToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Shows a stored calendar day (a birthday, a departure) as that same day in every time zone. */
export function calendarDate(day: string | Date): string {
  return new Date(day).toLocaleDateString(undefined, { timeZone: 'UTC' });
}
