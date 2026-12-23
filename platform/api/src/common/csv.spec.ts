import { describe, expect, it } from 'vitest';
import { csvCell } from './csv';

describe('csvCell', () => {
  it('quotes text and doubles embedded quotes', () => expect(csvCell('a "b", c')).toBe('"a ""b"", c"'));
  it('keeps a spreadsheet from running a cell', () => {
    for (const v of ['=1+1', '+1+1', '-1+1', '@SUM(A1)', '\t=1']) expect(csvCell(v)).toBe(`"'${v}"`);
  });
  it('keeps plain numbers and blanks', () => expect([csvCell(-12.5), csvCell(null), csvCell(0)]).toEqual(['"-12.5"', '""', '"0"']));
});
