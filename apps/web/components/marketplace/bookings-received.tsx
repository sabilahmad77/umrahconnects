'use client';

import Link from 'next/link';
import { toast } from 'sonner';
import { EmptyState, LoadingState, QueryFailure, Select } from '@/components/ui/system';
import { apiErrorMessage } from '@/lib/api-error';
import { bookingTransitions } from '@/lib/booking-transitions';
import { useUpdateMarketplaceBooking, useVendorBookings } from '@/hooks/use-marketplace';
import { formatMoney } from './listing-rules';
import { calendarDate } from '@/lib/dates';
import { plural } from '@/components/social/social-utils';

/** Every marketplace booking of the organization, those that began as an accepted offer included. */
export function BookingsReceived({ canManage }: { canManage: boolean }) {
  const { data = [], isLoading, error, refetch } = useVendorBookings();
  if (error) return <QueryFailure error={error} onRetry={() => refetch()} />;
  if (isLoading) return <LoadingState label="Loading bookings…" />;
  return <BookingsTable label="Marketplace bookings" bookings={data} canManage={canManage} withListing />;
}

/** On an organization's own bookings page: the way to the bookings that came through the marketplace. */
export function MarketplaceBookingsNote({ enabled }: { enabled: boolean }) {
  const { data = [] } = useVendorBookings(enabled);
  if (!data.length) return null;
  return (
    <p className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
      {plural(data.length, 'booking')} came through the marketplace.{' '}
      <Link href="/marketplace?tab=bookings" className="font-semibold text-brand-700 underline">Open marketplace bookings</Link>
    </p>
  );
}

export function BookingsTable({
  label,
  bookings,
  canManage,
  withListing = false,
}: {
  label: string;
  bookings: any[];
  canManage: boolean;
  withListing?: boolean;
}) {
  const update = useUpdateMarketplaceBooking();
  if (!bookings.length) return <div className="rounded-xl border border-gray-200 bg-white"><EmptyState title="No bookings yet" description="Bookings travelers make on your published listings appear here." /></div>;
  return (
    <div role="region" aria-label={label} tabIndex={0} className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
      <table className="w-full text-sm">
        <thead className="border-b border-gray-200 text-xs text-gray-600">
          <tr>
            <th className="p-3 text-left">Customer</th>
            {withListing && <th className="p-3 text-left">Service</th>}
            <th className="p-3 text-left">Dates</th>
            <th className="p-3 text-left">Party</th>
            <th className="p-3 text-left">Total</th>
            <th className="p-3 text-left">Status</th>
            <th className="p-3 text-left">Payment</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-50">
          {bookings.map((b: any) => {
            const next = bookingTransitions(b.status);
            return (
              <tr key={b.id}>
                <td className="p-3">
                  <p className="font-medium text-gray-900">{b.customerName}</p>
                  <p className="text-xs text-gray-600">{b.customerEmail ?? b.customerPhone ?? ''}</p>
                </td>
                {withListing && (
                  <td className="min-w-[12rem] p-3">
                    <Link href={`/marketplace/${b.listing.id}`} className="font-medium text-brand-700 underline">{b.listing.name}</Link>
                  </td>
                )}
                <td className="p-3 text-xs text-gray-600">
                  {b.startDate ? calendarDate(b.startDate) : '—'}
                  {b.endDate ? ` → ${calendarDate(b.endDate)}` : ''}
                </td>
                <td className="p-3">{b.partySize}</td>
                <td className="whitespace-nowrap p-3 font-medium">{formatMoney(b.totalAmountCents, b.currency)}</td>
                <td className="p-3">
                  {canManage && next.length > 0 ? (
                    // Only the transitions the server accepts from this state (PAID/REFUNDED come from payments).
                    <Select
                      aria-label={`Status of the booking for ${b.customerName}`}
                      value={b.status}
                      disabled={update.isPending}
                      onChange={async (e) => {
                        try {
                          await update.mutateAsync({ id: b.id, status: e.target.value });
                          toast.success('Booking updated');
                        } catch (err) {
                          toast.error(apiErrorMessage(err, 'The booking could not be updated.'));
                        }
                      }}
                      className="py-1 text-xs"
                    >
                      {[b.status, ...next].map((s: string) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </Select>
                  ) : (
                    <span className="text-xs font-medium text-gray-700">{b.status}</span>
                  )}
                </td>
                <td className="p-3 text-xs font-medium text-gray-700">{b.paymentStatus}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
