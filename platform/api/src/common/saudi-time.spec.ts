import { describe, expect, it } from 'vitest';
import { saudiDate, saudiMonths, saudiToday, saudiYear } from './saudi-time';

describe('Saudi calendar', () => {
  const lastMoment = new Date('2026-12-31T20:59:59.999Z');
  const newYear = new Date('2026-12-31T21:00:00.000Z');

  it('a day, month and year start at 21:00 UTC', () => {
    expect([saudiDate(lastMoment), saudiDate(newYear)]).toEqual(['2026-12-31', '2027-01-01']);
    expect([saudiYear(lastMoment), saudiYear(newYear)]).toEqual([2026, 2027]);
    expect(saudiToday(newYear).toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('lists months without gaps or overlaps, across a year and from the last day of a long month', () => {
    const months = saudiMonths(4, newYear);
    expect(months.map((m) => m.month)).toEqual(['2026-10', '2026-11', '2026-12', '2027-01']);
    expect(months[3].start).toEqual(newYear);
    for (let i = 1; i < months.length; i++) expect(months[i].start).toEqual(months[i - 1].end);
    expect(saudiMonths(2, new Date('2026-03-31T12:00:00Z')).map((m) => m.month)).toEqual(['2026-02', '2026-03']);
  });
});
