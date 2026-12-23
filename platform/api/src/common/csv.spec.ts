import { describe, expect, it } from 'vitest';
import { csvCell, toCsv } from './csv';

describe('CSV files', () => {
  it('starts with the UTF-8 mark so Arabic names open correctly in Excel', () => {
    const csv = toCsv([['Name'], ['شركة النور']]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1)).toBe('"Name"\r\n"شركة النور"\r\n');
  });

  it('keeps text from running as a formula, and leaves numbers alone', () => {
    expect(csvCell('=1+1')).toBe(`"'=1+1"`);
    expect(csvCell('-12.50')).toBe('"-12.50"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(null)).toBe('""');
  });
});
