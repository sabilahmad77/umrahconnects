/**
 * Which fields of the open page hold something typed that is not saved yet.
 *
 * It follows the real fields instead of asking each form to report, so a new form is covered
 * without doing anything. A field counts while it is on the page and differs from what it held
 * when the person came to it. Text counts anywhere in the page's content, because many panels
 * save with a button and no form; a choice or a file counts only in a form or a dialog, because
 * elsewhere it takes effect at once. Put `data-not-work` around text that only filters a list.
 */
import { onSessionBoundary } from './session-data';

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const before = new Map<Field, { value: string; since: number }>();

const FIELD = 'input, textarea, select';
/** Searching and signing in are not work that can be lost. */
const NOT_WORK = '[type=search], [type=password], [role=search] *, [data-not-work] *, [aria-label^="Search"]';
const TEXT = 'textarea, input:not([type=checkbox], [type=radio], [type=file])';

const isField = (target: unknown): target is Field =>
  !!(target as Element | null)?.matches?.(FIELD) && !(target as Element).matches(NOT_WORK)
  && !!(target as Element).closest((target as Element).matches(TEXT) ? 'main, form, [role=dialog]' : 'form, [role=dialog]');

function valueOf(field: Field): string {
  if ('files' in field && field.type === 'file') return String(field.files?.length ?? 0);
  if ('checked' in field && (field.type === 'checkbox' || field.type === 'radio')) return String(field.checked);
  return field.value;
}

/** Call when a field gets the focus, before anything in it changes. */
export function rememberField(target: unknown) {
  if (isField(target) && !before.has(target)) before.set(target, { value: valueOf(target), since: Date.now() });
}

/** Call when a field changed without getting the focus first, as a file field does. */
export function noteChange(target: unknown) {
  if (isField(target) && !before.has(target)) before.set(target, { value: target.type === 'file' ? '0' : '', since: Date.now() });
}

/** When the person began on what is typed and unsaved now; `Infinity` when nothing is. */
export function typingSince(): number {
  let since = Infinity;
  for (const [field, start] of before) {
    if (!field.isConnected) before.delete(field);
    else if (valueOf(field) !== start.value) since = Math.min(since, start.since);
  }
  return since;
}

export const hasTypedText = () => typingSince() !== Infinity;

/** Writes the page sends on its own while someone is typing; they save nothing of it. */
const BACKGROUND = /\/read(-all)?$|\/auth\//;

/** A write to `url` was saved, or the page is being left on purpose: what the fields hold now is the new start. */
export function forgetTyped(url = '') {
  if (BACKGROUND.test(url.split('?')[0])) return;
  for (const field of before.keys()) {
    if (field.isConnected) before.set(field, { value: valueOf(field), since: Date.now() });
    else before.delete(field);
  }
}

onSessionBoundary(() => before.clear());
