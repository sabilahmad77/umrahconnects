import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { answer } = vi.hoisted(() => ({ answer: { current: {} as any } }));
vi.mock('../hooks/use-records', () => ({ useRecordSearch: () => answer.current }));

import { RecordSelect, travelerChoice } from '../components/ui/record-select';

const person = (id: string, firstNameEn: string) => ({ id, firstNameEn, lastNameEn: 'Khan', passportNumber: `P-${id}` });
const field = (props: Partial<React.ComponentProps<typeof RecordSelect>> = {}) => renderToStaticMarkup(
  <RecordSelect resource="pilgrims" label="Lead pilgrim *" noun="pilgrim" empty="Choose a pilgrim…" value="" onPick={() => {}} describe={travelerChoice} {...props} />,
);

describe('a field that chooses one of many records', () => {
  beforeEach(() => { answer.current = { data: { items: [person('1', 'Aisha'), person('2', 'Omar')], total: 1240 } }; });

  it('says that more records exist and chooses nobody by itself', () => {
    const html = field();
    expect(html).toContain('Showing 2 of 1,240. Search to find the others.');
    expect(html).toContain('aria-label="Find a pilgrim"');
    expect(html).toMatch(/<option value="" selected="">Choose a pilgrim…<\/option>/);
    expect(html).toContain('Aisha Khan · P-1');
  });

  it('keeps the record chosen earlier although the matches do not hold it', () => {
    expect(field({ value: '9', chosen: person('9', 'Maryam') })).toMatch(/<option value="9" selected="">Maryam Khan · P-9<\/option>/);
  });

  it('leaves out records that cannot be chosen', () => {
    expect(field({ usable: (p) => p.id !== '1' })).not.toContain('Aisha');
  });

  it('says so when the list could not be loaded', () => {
    answer.current = { error: new Error('offline') };
    expect(field()).toContain('The list could not be loaded.');
  });
});
