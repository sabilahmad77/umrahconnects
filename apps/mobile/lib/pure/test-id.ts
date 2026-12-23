/** "Departure (YYYY-MM-DD)" becomes "departure": hints in brackets and anything after a comma are left out. */
const slug = (label: string) =>
  label.replace(/\([^)]*\)/g, ' ').split(',')[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * The id a device test finds an element by, made from the element's kind and its wording:
 * ('field', 'Departure (YYYY-MM-DD)') is "field-departure" and ('option', 'Type', 'UMRAH') is
 * "option-type-umrah". Rewording a hint does not break a test; rewording the label does.
 */
export const testId = (kind: string, ...labels: string[]): string => [kind, ...labels.map(slug)].join('-');
