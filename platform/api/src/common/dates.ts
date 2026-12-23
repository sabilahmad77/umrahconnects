import { BadRequestException } from '@nestjs/common';

/** Saudi Arabia is three hours ahead of UTC all year (no daylight saving). */
const SAUDI_OFFSET_MS = 3 * 60 * 60 * 1000;
const WRITTEN_DAY = /^(\d{4}-\d{2}-\d{2})(T[\d:.,]+)?$/;

/** The calendar day of a moment in Saudi Arabia, as the midnight a date column stores. */
export function saudiDay(moment: Date): Date {
  const d = new Date(moment.getTime() + SAUDI_OFFSET_MS);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/** Today in Saudi Arabia. Between 00:00 and 03:00 there, the UTC day is still yesterday. */
export const saudiToday = () => saudiDay(new Date());

/**
 * The calendar day a client means by a date field. A plain day is taken as written. A moment
 * with a zone is the day it falls on in Saudi Arabia: a date picker there sends midnight as
 * 21:00 UTC of the day before, which would otherwise be stored one day early.
 */
export function calendarDay(value: string | Date): Date {
  if (value instanceof Date) return saudiDay(value);
  const written = WRITTEN_DAY.exec(value.trim());
  if (written) return new Date(written[1]);
  const moment = new Date(value);
  return isNaN(moment.getTime()) ? moment : saudiDay(moment);
}

/** "2026-12-25 14:30 (Saudi time)", for messages to staff. */
export function saudiTime(moment: Date): string {
  const local = new Date(moment.getTime() + SAUDI_OFFSET_MS).toISOString();
  return `${local.slice(0, 16).replace('T', ' ')} (Saudi time)`;
}

/** A return date before the departure date is refused (400) instead of stored. */
export function assertDateOrder(departure?: string | Date | null, ret?: string | Date | null) {
  if (departure && ret && new Date(ret).getTime() < new Date(departure).getTime()) {
    throw new BadRequestException('The return date cannot be before the departure date');
  }
}
