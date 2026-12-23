import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { state, mutation } = vi.hoisted(() => ({
  state: { allowed: [] as string[] },
  mutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('../hooks/use-capabilities', () => ({ useCapabilities: () => ({ can: (c: string) => state.allowed.includes(c) }) }));
vi.mock('../hooks/use-api', () => ({
  usePilgrims: () => ({ data: { items: [{ id: 'p1', firstNameEn: 'Test', lastNameEn: 'Traveler', status: 'LEAD' }], total: 1 }, refetch: vi.fn() }),
  usePilgrimStats: () => ({ data: { total: 1, byStatus: {} }, refetch: vi.fn() }),
  useCreatePilgrim: mutation, useUpdatePilgrim: mutation, useDeletePilgrim: mutation,
  useRestorePilgrim: mutation, useErasePilgrim: mutation,
}));

import { PilgrimList } from '../components/pilgrims/pilgrim-list';

describe('traveler list actions follow the account’s permissions', () => {
  beforeEach(() => { state.allowed = []; });

  it('offers no export, archive or archived list without permission', () => {
    const html = renderToStaticMarkup(<PilgrimList />);
    expect(html).toContain('Test Traveler');
    for (const text of ['Export', 'Archived', 'aria-label="Archive Test Traveler"']) expect(html).not.toContain(text);
  });

  it('offers the export only with the export permission', () => {
    state.allowed = ['crm:pilgrim:export'];
    const html = renderToStaticMarkup(<PilgrimList />);
    expect(html).toContain('Export');
    expect(html).not.toContain('Archived');
  });

  it('offers archiving and the archived list with the delete permission', () => {
    state.allowed = ['crm:pilgrim:delete'];
    const html = renderToStaticMarkup(<PilgrimList />);
    expect(html).toContain('aria-label="Archive Test Traveler"');
    expect(html).toContain('Archived');
    expect(html).not.toContain('Export');
  });
});
