import { afterEach, describe, expect, it, vi } from 'vitest';
import { calendarDay, saudiDay, saudiTime, saudiToday } from './dates';

const text = (d: Date) => d.toISOString();

describe('Saudi dates', () => {
  afterEach(() => vi.useRealTimers());

  it('today changes at midnight in Saudi Arabia, which is 21:00 UTC', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T20:59:59Z'));
    expect(text(saudiToday())).toBe('2026-12-24T00:00:00.000Z');
    vi.setSystemTime(new Date('2026-12-24T21:00:00Z'));
    expect(text(saudiToday())).toBe('2026-12-25T00:00:00.000Z');
  });

  it('keeps a written day and reads a moment as its Saudi day', () => {
    for (const same of ['2026-12-25', '2026-12-25T23:30:00', '2026-12-24T21:00:00.000Z', '2026-12-25T00:00:00.000Z', '2026-12-25T00:00:00+03:00', '2026-12-25T20:59:00Z']) {
      expect([same, text(calendarDay(same))]).toEqual([same, '2026-12-25T00:00:00.000Z']);
    }
    expect(text(calendarDay('2026-12-31T21:00:00Z'))).toBe('2027-01-01T00:00:00.000Z');
    expect(Number.isNaN(calendarDay('no date').getTime())).toBe(true);
  });

  it('writes times for staff in Saudi time', () => {
    expect(saudiTime(new Date('2026-12-24T22:15:00Z'))).toBe('2026-12-25 01:15 (Saudi time)');
    expect(text(saudiDay(new Date('2026-12-24T22:15:00Z')))).toBe('2026-12-25T00:00:00.000Z');
  });
});
