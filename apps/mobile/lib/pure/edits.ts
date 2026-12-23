/**
 * Two people editing one record. The server refuses a save made from an older copy; these
 * helpers bring in the newer record without losing what was typed.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */

/** The server's code for "somebody else saved this record while you were editing it". */
export const CHANGED_MEANWHILE = 'CHANGED_MEANWHILE';

/** Form values are texts, or records chosen from a list, which are the same when their ids are. */
export function sameValue(a: any, b: any): boolean {
  if (a && b && typeof a === 'object' && typeof b === 'object') return a.id === b.id;
  return a === b || (a == null && b == null);
}

/** Every field the person changed keeps their value; every other field takes the newer one. */
export function rebaseDraft<D extends object>(opened: D, typed: D, latest: D): D {
  const next = { ...latest };
  for (const key of Object.keys(latest) as (keyof D)[]) if (!sameValue(typed[key], opened[key])) next[key] = typed[key];
  return next;
}

/** The stored record already says what was typed: the save that got no answer did arrive. */
export function alreadySaved<D extends object>(typed: D, stored: D): boolean {
  const plain = (value: any) => (typeof value === 'string' ? value.trim() : value);
  return (Object.keys(stored) as (keyof D)[]).every((key) => sameValue(plain(typed[key]), plain(stored[key])));
}

/** What the other person changed, split by whether the form now shows their value or the typed one. */
export function changesBetween<D extends object>(opened: D, latest: D, shown: D): { taken: (keyof D)[]; kept: (keyof D)[] } {
  const changed = (Object.keys(latest) as (keyof D)[]).filter((key) => !sameValue(opened[key], latest[key]));
  return { taken: changed.filter((key) => sameValue(shown[key], latest[key])), kept: changed.filter((key) => !sameValue(shown[key], latest[key])) };
}

/** A value from the other person's version, short enough for a notice. */
export function describeValue(value: any): string {
  if (value && typeof value === 'object') {
    return value.name || value.plateNumber || (value.roomNumber && `Room ${value.roomNumber}`) || [value.firstName, value.lastName].filter(Boolean).join(' ') || 'another record';
  }
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!text) return 'empty';
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/** A single record from an answer that may be the record itself or a list holding it. */
export function pickRecord(data: any, id: string): any | null {
  if (data?.id === id) return data;
  const rows = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
  return rows.find((row: any) => row?.id === id) ?? null;
}
