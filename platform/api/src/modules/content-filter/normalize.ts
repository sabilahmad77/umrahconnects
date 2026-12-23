/** Arabic vowel marks and Quranic annotation signs, tatweel, and invisible formatting characters. */
const IGNORED = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640\u00AD\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;

/**
 * Text as the filter compares it: lower case, Arabic spelling variants unified, a letter
 * repeated three or more times reduced to `stretched`, and everything that is not a letter
 * or a digit turned into a single space. Terms and posts go through the same steps.
 */
export function normalizeText(text: string, stretched: '$1' | '$1$1' = '$1'): string {
  return text
    .normalize('NFKC')
    .replace(IGNORED, '')
    .toLowerCase()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ىی]/g, 'ي')
    .replace(/ک/g, 'ك')
    .replace(/ة/g, 'ه')
    .replace(/(\p{L})\1{2,}/gu, stretched)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * The first term found in `text`. Only whole words match, so a term never catches a longer,
 * innocent word that happens to contain it. A stretched letter may stand for one letter or for
 * two, as in a term that is itself spelled with a double letter, so both readings are tried.
 */
export function findBlockedTerm<T extends { normalized: string }>(text: string, terms: T[]): T | undefined {
  const readings = [` ${normalizeText(text)} `, ` ${normalizeText(text, '$1$1')} `];
  return terms.find((t) => readings.some((reading) => reading.includes(` ${t.normalized} `)));
}
