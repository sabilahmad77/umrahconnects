import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { StorableTextPipe, findUnstorableText } from './storable-text.pipe';

describe('text the database can store', () => {
  it('names the first field that cannot be stored', () => {
    expect(findUnstorableText({ a: 'fine', b: { list: ['x', 'bad\u0000'] } })).toBe('b.list.1');
    expect(findUnstorableText({ a: 'half \ud800 pair' })).toBe('a');
    expect(findUnstorableText({ ['k\u0000']: 1 })).toBe('field name');
  });

  it('leaves ordinary text alone, Arabic and emoji included', () => {
    expect(findUnstorableText({ a: 'مكة المكرمة', b: '🕋 trip', c: 'line\nbreak\ttab', d: null, e: 3 })).toBeNull();
  });

  it('checks bodies, queries and path values, not values made by decorators', () => {
    const pipe = new StorableTextPipe();
    expect(() => pipe.transform({ q: '\u0000' }, { type: 'query' })).toThrow(BadRequestException);
    expect(() => pipe.transform('\u0000', { type: 'param', data: 'id' })).toThrow('id contains');
    expect(pipe.transform({ q: '\u0000' }, { type: 'custom' })).toEqual({ q: '\u0000' });
  });
});
