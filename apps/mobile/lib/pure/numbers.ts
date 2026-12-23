/**
 * Numbers typed on Arabic, Persian and European keyboards.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */

/** Arabic-Indic (٠-٩) and Persian (۰-۹) digits as 0-9, and the Arabic decimal and thousands marks as `.` and `,`. */
export function toWesternDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',');
}

/**
 * An amount as plain `1234.5`: a comma with one or two digits after it is a decimal mark (`12,50`).
 * `1,000` is returned as typed, for the caller to refuse: it can mean a thousand or, in a currency
 * with three decimals, one.
 */
export function plainAmount(text: string): string {
  const t = toWesternDigits(text).trim();
  return /^\d+,\d{1,2}$/.test(t) ? t.replace(',', '.') : t;
}
