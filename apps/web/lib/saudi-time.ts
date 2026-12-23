/**
 * Business days follow Saudi time (UTC+3 all year), as the server's months and due dates do.
 * `new Date().toISOString()` gives the UTC day, which is still yesterday until 03:00 in Saudi Arabia.
 */
const inSaudi = (moment: Date) => new Date(moment.getTime() + 3 * 60 * 60 * 1000).toISOString();

/** Today in Saudi Arabia, `2027-01-01`: for date fields and file names. */
export const saudiDate = (moment: Date = new Date()): string => inSaudi(moment).slice(0, 10);

/** A moment for a spreadsheet, `2027-01-01 01:30` in Saudi time; blank when there is none. */
export function saudiDateTime(value?: string | null): string {
  const moment = new Date(value ?? '');
  return Number.isNaN(moment.getTime()) ? '' : inSaudi(moment).slice(0, 16).replace('T', ' ');
}
