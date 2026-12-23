'use client';

import { useId, useState } from 'react';
import { Input, Select } from '@/components/ui/system';
import { useRecordSearch } from '@/hooks/use-records';

export const travelerName = (p: any): string =>
  [p?.firstNameEn, p?.lastNameEn].filter(Boolean).join(' ') || [p?.firstNameAr, p?.lastNameAr].filter(Boolean).join(' ') || 'Traveler';
export const travelerChoice = (p: any): string => [travelerName(p), p?.passportNumber].filter(Boolean).join(' · ');

/**
 * A field that chooses one of the organization's records. An organization can have thousands, so
 * the list holds the newest matches and typing finds the others. The record chosen stays on the
 * list whatever is typed next.
 */
export function RecordSelect({ resource, label, noun, value, chosen, onPick, describe, empty, usable, hint, error, disabled }: {
  resource: 'pilgrims' | 'bookings' | 'groups';
  label: string;
  /** What is searched for, such as "traveler". */
  noun: string;
  value: string;
  /** The record behind `value` when it was chosen before this field opened. */
  chosen?: any;
  onPick: (id: string, record?: any) => void;
  describe: (record: any) => string;
  /** The first choice, which stands for no record. */
  empty: string;
  usable?: (record: any) => boolean;
  hint?: string;
  error?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<any>(null);
  const query = useRecordSearch(resource, search);
  const found = (query.data?.items ?? []).filter((r) => !usable || usable(r));
  const current = [picked, chosen].find((r) => r?.id === value);
  const items = current && !found.some((r) => r.id === value) ? [current, ...found] : found;
  const total = query.data?.total ?? 0;
  const loaded = query.data?.items.length ?? 0;
  const note = query.error ? 'The list could not be loaded. Try again.'
    : query.isLoading ? 'Loading…'
      : search.trim() && !total ? `No ${noun} matches “${search.trim()}”.`
        : total > loaded ? `Showing ${loaded} of ${total.toLocaleString()}. Search to find the others.`
          : '';

  return (
    <div>
      <label htmlFor={id} className="block text-xs font-semibold text-gray-700 mb-1">{label}</label>
      <Input type="search" aria-label={`Find a ${noun}`} placeholder={`Find a ${noun}…`} value={search} maxLength={200} disabled={disabled}
        onChange={(e) => setSearch(e.target.value)}
        // Enter would send the form this field is part of.
        onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
        className="mb-1.5 w-full" />
      <Select id={id} value={value} disabled={disabled} className="w-full" aria-invalid={error ? true : undefined} aria-describedby={`${id}-note`}
        onChange={(e) => {
          const record = items.find((r) => r.id === e.target.value);
          setPicked(record ?? null);
          onPick(e.target.value, record);
        }}>
        <option value="">{empty}</option>
        {items.map((r) => <option key={r.id} value={r.id}>{describe(r)}</option>)}
      </Select>
      <div id={`${id}-note`} className="mt-1 space-y-0.5 text-xs">
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <p role="status" className="text-gray-600">{note}</p>
        {hint && <p className="text-gray-600">{hint}</p>}
      </div>
    </div>
  );
}
