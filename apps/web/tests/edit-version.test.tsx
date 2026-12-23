import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { licenceNote } from '../components/transport/transport-tabs';
import { useEditVersion } from '../hooks/use-edit-version';
import { calendarDate, saudiToday } from '../lib/dates';

const source = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');

/** The edit forms of each file: every full save must carry the version the form was opened with. */
const EDIT_FORMS: Record<string, number> = {
  'components/bookings/booking-detail.tsx': 2,
  'components/compliance/visa-detail.tsx': 1,
  'components/finance/invoice-detail.tsx': 1,
  'components/groups/group-detail.tsx': 1,
  'components/hotels/hotel-bookings-view.tsx': 1,
  'components/hotels/hotel-detail.tsx': 4,
  'components/packages/packages-view.tsx': 1,
  'components/pilgrims/pilgrim-detail.tsx': 1,
  'components/pilgrims/pilgrim-list.tsx': 1,
  'components/transport/fleet-forms.tsx': 3,
  'components/transport/trip-shared.tsx': 1,
};

describe('two people editing the same record', () => {
  it.each(Object.entries(EDIT_FORMS))('%s sends the opened version with each edit', (file, forms) => {
    expect(source(file).match(/rowVersion: (version\.opened|editing\.rowVersion|editPilgrim\.rowVersion),/g)).toHaveLength(forms);
  });

  it('starts from the version of the opened record, and from none for a new one', () => {
    const client = new QueryClient();
    const Probe = ({ record }: { record?: { rowVersion: number } }) => <i>{String(useEditVersion(record).opened)}</i>;
    const opened = (record?: { rowVersion: number }) => renderToStaticMarkup(<QueryClientProvider client={client}><Probe record={record} /></QueryClientProvider>);
    expect(opened({ rowVersion: 7 })).toBe('<i>7</i>');
    expect(opened()).toBe('<i>undefined</i>');
  });
});

describe('dates in Saudi time', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('changes day at midnight in Saudi Arabia, not in UTC', () => {
    expect(saudiToday(new Date('2027-01-31T20:59:59Z'))).toBe('2027-01-31');
    expect(saudiToday(new Date('2027-01-31T21:00:00Z'))).toBe('2027-02-01');
  });

  it('shows a stored day as that day, whatever the time zone of the reader', () => {
    expect(calendarDate('2027-02-01T00:00:00.000Z')).toBe('1 Feb 2027');
  });

  it('keeps a driving licence valid through its last day', () => {
    vi.useFakeTimers({ now: new Date('2027-02-01T12:00:00Z') });
    expect(licenceNote('2027-02-01T00:00:00.000Z')?.text).toContain('Licence expires');
    expect(licenceNote('2027-01-31T00:00:00.000Z')?.text).toContain('Licence expired');
  });
});
