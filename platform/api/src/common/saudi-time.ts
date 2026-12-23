/**
 * Business days, months and years follow Saudi time, which is UTC+3 all year. The server's own
 * clock runs in UTC: without this, what happens between midnight and 03:00 in Saudi Arabia is
 * counted in the day (and at a month's end, the month) before.
 */
const OFFSET_MS = 3 * 60 * 60 * 1000;

/** `2027-01-01`: the calendar day in Saudi Arabia at `moment`. */
export const saudiDate = (moment: Date = new Date()): string =>
  new Date(moment.getTime() + OFFSET_MS).toISOString().slice(0, 10);

export const saudiYear = (moment: Date = new Date()): number => Number(saudiDate(moment).slice(0, 4));

/** The last `count` Saudi months, oldest first and the current one last: `start` is included, `end` is not. */
export function saudiMonths(count: number, moment: Date = new Date()): { month: string; start: Date; end: Date }[] {
  const [year, month] = saudiDate(moment).split('-').map(Number);
  const startOf = (back: number) => new Date(Date.UTC(year, month - 1 - back, 1) - OFFSET_MS);
  return Array.from({ length: count }, (_, i) => {
    const back = count - 1 - i;
    return { month: saudiDate(startOf(back)).slice(0, 7), start: startOf(back), end: startOf(back - 1) };
  });
}
