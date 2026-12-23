import Link from 'next/link';
import { CalendarClock } from 'lucide-react';

/** The lists a reminder can open. The number of days is the server's (platform/api, expiring-records.ts). */
const TEXT = {
  '/pilgrims': 'Travelers whose passport expires within 180 days, the earliest first. This is only a reminder: check how long the passport must be valid for the journey.',
  '/compliance': 'Approved visas that expire within 30 days, the earliest first.',
  '/transport/drivers': 'Drivers whose licence expires within 30 days, the earliest first.',
} as const;

/** `?expiring=1` in the address of one of these lists. */
export type ExpiringSearch = { searchParams: Promise<{ expiring?: string | string[] }> };
export const expiringOnly = async ({ searchParams }: ExpiringSearch) => (await searchParams).expiring === '1';

/** Says that the list below is not the whole list, and leads back to it. */
export function ExpiringNotice({ list }: { list: keyof typeof TEXT }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm text-gray-800">
      <p className="flex min-w-0 items-center gap-2"><CalendarClock aria-hidden="true" className="h-4 w-4 shrink-0 text-orange-800" /> <span>{TEXT[list]}</span></p>
      <Link href={list} className="inline-flex min-h-11 items-center font-semibold text-brand-700 underline">Show all</Link>
    </div>
  );
}
