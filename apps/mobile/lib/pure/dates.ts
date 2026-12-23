/**
 * Calendar days typed and shown as YYYY-MM-DD.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */
import { isIsoDate } from './documents.ts';

/** A typed day: `undefined` when blank, `null` when it is not a real calendar day. */
export function typedDay(text: string | null | undefined): string | undefined | null {
  const t = (text ?? '').trim();
  if (!t) return undefined;
  return isIsoDate(t) ? t : null;
}

/** The day part of an API date, for a form field. */
export function dayField(iso?: string | null): string {
  return typeof iso === 'string' ? iso.slice(0, 10) : '';
}

/** A calendar day for reading. Read as UTC, so it never shifts with the phone's time zone. */
export function showDay(iso?: string | null): string | null {
  const date = new Date(iso ?? '');
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString(undefined, { timeZone: 'UTC' });
}

/** Departure to return, or whichever is known. */
export function dayRange(from?: string | null, to?: string | null): string {
  return [showDay(from), showDay(to)].filter(Boolean).join(' – ');
}

/** A moment, in the phone's own time zone. */
export function showMoment(iso?: string | null): string {
  const date = new Date(iso ?? '');
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * A typed local date and time as an ISO moment: `undefined` when both are blank, `null` when
 * they are incomplete or not real.
 */
export function typedMoment(day: string, time: string): string | undefined | null {
  if (!day.trim() && !time.trim()) return undefined;
  const d = typedDay(day);
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time.trim());
  if (!d || !m) return null;
  const [year, month, date] = d.split('-').map(Number);
  return new Date(year, month - 1, date, Number(m[1]), Number(m[2])).toISOString();
}

/** The end of a typed day on this phone, as an ISO moment: something valid until a day still counts all through it. */
export function endOfDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date, 23, 59, 59).toISOString();
}

/** Today on this phone, as YYYY-MM-DD. */
export const todayLocal = (now = new Date()): string => momentFields(now.toISOString()).day;

/** Server messages name moments in UTC; the rest of the app shows the phone's own time. */
export function withLocalTimes(message: string): string {
  return message.replace(/(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC/g, (_all, day: string, time: string) => showMoment(`${day}T${time}:00Z`));
}

/** The local day and time of an API moment, for form fields. */
export function momentFields(iso?: string | null): { day: string; time: string } {
  const date = new Date(iso ?? '');
  if (Number.isNaN(date.getTime())) return { day: '', time: '' };
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    day: `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`,
    time: `${two(date.getHours())}:${two(date.getMinutes())}`,
  };
}
