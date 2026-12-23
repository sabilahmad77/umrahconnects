/**
 * Which fields of the open page hold something typed that is not saved yet.
 *
 * It follows the real fields instead of asking each form to report, so a new form is covered
 * without doing anything. A field counts while it is on the page and differs from what it held
 * when the person came to it. Text counts anywhere in the page's content, because many panels
 * save with a button and no form; a choice or a file counts only in a form, a dialog or a panel
 * marked `data-work`, because elsewhere it takes effect at once. Put `data-not-work` around text
 * that only filters a list.
 */
import { onSessionBoundary } from './session-data';

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const before = new Map<Field, { value: string; since: number }>();

/** Everything in one of these is saved together by its own button. */
const WORK = 'form, [role=dialog], [data-work]';
const FIELD = 'input, textarea, select';
/** Searching and signing in are not work that can be lost. */
const NOT_WORK = '[type=search], [type=password], [role=search] *, [data-not-work] *, [aria-label^="Search"]';
const TEXT = 'textarea, input:not([type=checkbox], [type=radio], [type=file])';

const isField = (target: unknown): target is Field =>
  !!(target as Element | null)?.matches?.(FIELD) && !(target as Element).matches(NOT_WORK)
  && !!(target as Element).closest((target as Element).matches(TEXT) ? `main, ${WORK}` : WORK);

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

/** The page is being left on purpose: what the fields hold now is the new start. */
export function forgetTyped(saved: (field: Field) => boolean = () => true) {
  for (const field of before.keys()) {
    if (!field.isConnected) before.delete(field);
    else if (saved(field)) before.set(field, { value: valueOf(field), since: Date.now() });
  }
}

/** Every text and number in what was sent, a line each. */
function textsIn(data: unknown): string {
  if (typeof FormData !== 'undefined' && data instanceof FormData) return textsIn([...data.values()].filter((v) => typeof v === 'string'));
  if (data && typeof data === 'object') return Object.values(data).map(textsIn).join('\n');
  return data == null ? '' : String(data).toLowerCase();
}

/**
 * `data` was saved at `url`. In a form or a dialog that is the form's own save. A page without
 * one has several things to save beside each other: liking a post saves nothing of the comment
 * being typed under it, and a new photo nothing of the profile. There a field is saved only
 * when what it holds was sent.
 */
export function savedTyped(url: string, data?: unknown) {
  if (BACKGROUND.test(url.split('?')[0])) return;
  const sent = textsIn(data);
  forgetTyped((field) => !!field.closest('form, [role=dialog]')
    || valueOf(field).toLowerCase().split('\n').every((line) => sent.includes(line.trim())));
}

onSessionBoundary(() => before.clear());
