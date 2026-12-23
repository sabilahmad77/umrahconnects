/** Excel reads a CSV as UTF-8, and so shows Arabic names correctly, only when it starts with this mark. */
const UTF8_MARK = '\uFEFF';

/** A CSV cell that a spreadsheet will not execute (leading = + - @ are formula triggers). */
export function csvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export const toCsv = (rows: unknown[][]): string =>
  `${UTF8_MARK}${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
