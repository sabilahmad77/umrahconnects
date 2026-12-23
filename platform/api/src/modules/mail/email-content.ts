/** The parts every email shares: who sends it, and its HTML form. Templates write plain text. */

/** Legal name of the company behind Umrah Connect; the website keeps the same one in apps/web/lib/company.ts. */
const COMPANY = 'VentraM Software Development FZCO';

export const EMAIL_FOOTER = {
  en: `\n--\nUmrah Connect is a product of ${COMPANY}.\nhttps://umrahconnect.io\n`,
  ar: `\n--\n\u200fUmrah Connect منتج من شركة ${COMPANY}.\nhttps://umrahconnect.io\n`,
} as const;

/** For people whose language is not known yet: English first, then the same in Arabic. */
export function bilingual(en: { subject: string; text: string }, ar: { subject: string; text: string }) {
  return { subject: `${en.subject} | ${ar.subject}`, text: `${en.text}\n* * *\n\n${ar.text}` };
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Direction of the first letter that has one, as browsers decide it for dir="auto" (not every mail app does). */
const isRightToLeft = (s: string) => /^[^A-Za-z\u0590-\u08ff\u200f]*[\u0590-\u08ff\u200f]/.test(s);

/**
 * The same text as HTML: one paragraph per blank-line block, Arabic set right to left. Only a line
 * that is nothing but a web address becomes a link, so a name written by a user never does.
 */
export function emailHtml(text: string): string {
  const paragraphs = text
    .trim()
    .split(/\n{2,}/)
    .map((block) => {
      const rtl = isRightToLeft(block);
      const lines = block.split('\n').map((line) => {
        const safe = escapeHtml(line);
        return /^https?:\/\/\S+$/.test(line) ? `<a href="${safe}" dir="ltr" style="color:#0F3D37;word-break:break-all">${safe}</a>` : safe;
      });
      return `<p dir="${rtl ? 'rtl' : 'ltr'}" style="margin:0 0 16px;text-align:${rtl ? 'right' : 'left'}">${lines.join('<br>')}</p>`;
    });
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:24px;background:#ffffff">' +
    '<div style="max-width:560px;margin:0 auto;font:16px/1.6 Arial,Helvetica,sans-serif;color:#1f2937">' +
    `${paragraphs.join('')}</div></body></html>`
  );
}
