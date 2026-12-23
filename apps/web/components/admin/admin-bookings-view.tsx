'use client';

import { useState } from 'react';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import { Badge, Button, DataTable, EmptyState, FilterBar, LoadingState, PageHeader, Pagination, QueryFailure, Search, Select } from '@/components/ui/system';
import { formatAmount } from '@/components/finance/money';
import { plural } from '@/components/social/social-utils';
import { useAdminBookings, useAdminFinance, useAdminTenants } from '@/hooks/use-admin';
import { useCapabilities } from '@/hooks/use-capabilities';
import { BOOKING_STATUSES, humanizeStatus } from '@/lib/statuses';

const PAGE_SIZE = 20;
const TONE: Record<string, 'neutral' | 'success' | 'warning' | 'danger'> = {
  DRAFT: 'neutral', PARTIALLY_PAID: 'warning', CANCELLED: 'danger', REFUNDED: 'danger',
};
const day = (value?: string | null) => (value ? new Date(value).toLocaleDateString('en-GB', { timeZone: 'UTC' }) : '—');

/** Money across the platform, one card per currency: different currencies are never added together. */
export function PlatformMoney() {
  const { data, isLoading, error, refetch } = useAdminFinance();
  if (error) return <QueryFailure error={error} onRetry={() => refetch()} />;
  if (isLoading || !data) return <LoadingState label="Loading money totals…" />;
  return (
    <section aria-label="Money across all organizations" className="space-y-3">
      <h2 className="text-base font-semibold text-gray-900">Money across all organizations</h2>
      {data.currencies.length === 0 ? (
        <p className="text-sm text-gray-600">No payments or open invoices yet.</p>
      ) : (
        data.currencies.map((c) => (
          <dl key={c.currency} aria-label={c.currency} className="grid grid-cols-2 gap-4 rounded-xl border border-gray-200 bg-white p-4 lg:grid-cols-4">
            <Figure label="Received" value={formatAmount(c.receivedCents, c.currency)} note={plural(c.payments, 'payment')} />
            <Figure label="Returned" value={formatAmount(c.returnedCents, c.currency)} note="refunds and lost disputes" />
            <Figure label="Kept" value={formatAmount(c.netCents, c.currency)} note="received minus returned" />
            <Figure label="Still owed" value={formatAmount(c.outstandingCents, c.currency)} note={plural(c.openInvoices, 'open invoice')} />
          </dl>
        ))
      )}
    </section>
  );
}

function Figure({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div>
      <dt className="text-xs text-gray-600">{label}</dt>
      <dd className="mt-1 text-lg font-bold text-gray-900">{value}</dd>
      <dd className="text-xs text-gray-600">{note}</dd>
    </div>
  );
}

/** Every organization's bookings, read-only: organizations manage their own. */
export function AdminBookingsView({ initialTenantId = '' }: { initialTenantId?: string }) {
  const { can } = useCapabilities();
  const [status, setStatus] = useState('');
  const [tenantId, setTenantId] = useState(initialTenantId);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const tenants = useAdminTenants({ limit: 200 });
  const { data, isLoading, error, refetch } = useAdminBookings({
    status: status || undefined, tenantId: tenantId || undefined, search: search.trim() || undefined, page, limit: PAGE_SIZE,
  });
  const filter = (set: (value: string) => void) => (e: { target: { value: string } }) => { set(e.target.value); setPage(1); };
  const items = data?.items ?? [];
  const filtered = !!(status || tenantId || search.trim());

  return (
    <div className="space-y-5 pb-10">
      <PageHeader
        title="All bookings"
        description="Bookings of every organization. Each organization manages its own."
        action={<Button variant="secondary" aria-label="Refresh bookings" onClick={() => refetch()}><RefreshCw aria-hidden="true" className="h-4 w-4" /></Button>}
      />
      {can('platform:finance:read') && <PlatformMoney />}

      <FilterBar>
        <div className="w-full sm:w-72"><Search label="Search by reference or organization" value={search} onChange={filter(setSearch)} maxLength={100} /></div>
        <div className="w-full sm:w-56">
          <Select aria-label="Organization" value={tenantId} onChange={filter(setTenantId)}>
            <option value="">All organizations</option>
            {(tenants.data?.items ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </div>
        <div className="w-full sm:w-48">
          <Select aria-label="Status" value={status} onChange={filter(setStatus)}>
            <option value="">All statuses</option>
            {BOOKING_STATUSES.map((s) => <option key={s} value={s}>{humanizeStatus(s)}</option>)}
          </Select>
        </div>
      </FilterBar>

      {error ? (
        <QueryFailure error={error} onRetry={() => refetch()} />
      ) : isLoading ? (
        <LoadingState label="Loading bookings…" />
      ) : items.length === 0 ? (
        <EmptyState title={filtered ? 'No bookings match this view' : 'No bookings yet'} description={filtered ? 'Clear the search, or widen the filters.' : undefined} />
      ) : (
        <>
          <p className="text-sm text-gray-600">{plural(data?.total ?? 0, 'booking')}</p>
          <DataTable label="Bookings of all organizations">
            <thead>
              <tr>
                <th>Booking</th><th>Organization</th><th>Package</th><th>Travelers</th><th>Travel dates</th><th>Total</th><th>Paid</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((b) => (
                <tr key={b.id}>
                  <td><p className="whitespace-nowrap font-medium text-gray-900">{b.bookingRef}</p><p className="text-xs text-gray-600">Created {day(b.createdAt)}</p></td>
                  <td><Link href={`/admin-tenants/${b.tenantId}`} className="font-medium text-brand-700 hover:underline">{b.tenantName ?? 'Unknown organization'}</Link></td>
                  <td>{b.package?.name ?? '—'}</td>
                  <td>{b.travelers}</td>
                  <td className="whitespace-nowrap">{b.departureDate ? `${day(b.departureDate)} – ${day(b.returnDate)}` : '—'}</td>
                  <td className="whitespace-nowrap">{formatAmount(b.totalAmountCents, b.currency)}</td>
                  <td className="whitespace-nowrap">{formatAmount(b.paidAmountCents, b.currency)}</td>
                  <td><Badge tone={TONE[b.status] ?? 'success'}>{humanizeStatus(b.status)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </DataTable>
          {(data?.totalPages ?? 1) > 1 && <Pagination page={page} pages={data?.totalPages ?? 1} onChange={setPage} />}
        </>
      )}
    </div>
  );
}
