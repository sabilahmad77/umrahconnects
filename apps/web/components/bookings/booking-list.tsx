'use client';
import { apiErrorMessage } from '@/lib/api-error';
import { Input, ModalSurface, Select, Textarea , Button , QueryFailure } from '@/components/ui/system';


import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Search, Plus, Download, RefreshCw, BookOpen,
  AlertCircle, MoreHorizontal, Eye, X, Loader2,
  CheckCircle2, Clock, FileEdit, XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  useBookings, useBookingStats, useCreateBooking,
  usePackages, usePilgrims,
} from '@/hooks/use-api';
import { cn } from '@/lib/utils';
import { useCapabilities } from '@/hooks/use-capabilities';
import { centsToMajor, formatAmount, parseMajorToCents } from '@/components/finance/money';
import { plural } from '@/components/social/social-utils';

// The real BookingStatus enum (prisma/schema.prisma). There is no PENDING state —
// filtering on it returned 400 and the "Pending" tile always read 0.
const STATUS: Record<string, { label: string; color: string; dot: string }> = {
  DRAFT:           { label: 'Draft',           color: 'bg-gray-100 text-gray-600',     dot: 'bg-gray-400' },
  CONFIRMED:       { label: 'Confirmed',       color: 'bg-green-100 text-green-700',   dot: 'bg-green-500' },
  PARTIALLY_PAID:  { label: 'Partially paid',  color: 'bg-yellow-100 text-yellow-700', dot: 'bg-yellow-500' },
  FULLY_PAID:      { label: 'Fully paid',      color: 'bg-emerald-100 text-emerald-700', dot: 'bg-emerald-500' },
  VISA_PROCESSING: { label: 'Visa processing', color: 'bg-indigo-100 text-indigo-700', dot: 'bg-indigo-500' },
  TRAVELING:       { label: 'Traveling',       color: 'bg-sky-100 text-sky-700',       dot: 'bg-sky-500' },
  COMPLETED:       { label: 'Completed',       color: 'bg-blue-100 text-blue-700',     dot: 'bg-blue-500' },
  CANCELLED:       { label: 'Cancelled',       color: 'bg-red-100 text-red-700',       dot: 'bg-red-500' },
  REFUNDED:        { label: 'Refunded',        color: 'bg-rose-100 text-rose-700',     dot: 'bg-rose-500' },
};

const FILTERS = ['ALL', 'DRAFT', 'CONFIRMED', 'PARTIALLY_PAID', 'FULLY_PAID', 'VISA_PROCESSING', 'TRAVELING', 'COMPLETED', 'CANCELLED', 'REFUNDED'];

function StatCard({ label, value, color, Icon }: { label: string; value: number; color: string; Icon?: any }) {
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4">
      <p className="text-2xl font-bold text-gray-900">{value.toLocaleString()}</p>
      <div className={cn('inline-flex items-center gap-1.5 text-xs font-medium mt-1', color)}>
        {Icon && <Icon className="h-3.5 w-3.5" />}
        {label}
      </div>
    </div>
  );
}

export function BookingList() {
  const router = useRouter();
  const { can } = useCapabilities();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const [showCreate, setShowCreate] = useState(false);
  const [viewBooking, setViewBooking] = useState<any | null>(null);

  const { data, isLoading, error, refetch } = useBookings({
    page,
    limit: 20,
    search: search || undefined,
    status: statusFilter !== 'ALL' ? statusFilter : undefined,
  });
  const { data: stats , error: bookingStatsError, refetch: retryBookingStats} = useBookingStats();
  const createBooking = useCreateBooking();

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.ceil(total / 20);

  if (error || bookingStatsError) return <QueryFailure error={error || bookingStatsError} onRetry={() => { refetch(); retryBookingStats(); }} />;
  return (
    <div className="space-y-5 pb-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Bookings</h1>
          <p className="text-sm text-gray-600 mt-0.5">{total.toLocaleString()} total bookings</p>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <Button variant="quiet" type="button" aria-label="Refresh information" onClick={() => refetch()} className="p-2 border border-gray-200 rounded-xl hover:bg-gray-50 text-gray-600 hover:text-gray-600 transition-colors">
            <RefreshCw className="h-4 w-4" />
          </Button>
          <Button variant="quiet" type="button"
            onClick={() => {
              const rows = items;
              if (!rows.length) { toast('Nothing to export'); return; }
              const header = ['bookingRef', 'status', 'totalAmountCents', 'paidAmountCents', 'currency', 'createdAt'];
              const csv = [
                header.join(','),
                ...rows.map((r: any) => header.map((k) => {
                  const v = r[k];
                  const s = v == null ? '' : String(v);
                  return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
                }).join(',')),
              ].join('\n');
              const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `bookings-${new Date().toISOString().slice(0, 10)}.csv`;
              a.click();
              URL.revokeObjectURL(url);
              toast.success(`Exported ${plural(rows.length, 'booking')}`);
            }}
            className="flex items-center gap-2 text-sm px-4 py-2 border border-gray-200 rounded-xl hover:bg-gray-50 text-gray-600 transition-colors"
          >
            <Download className="h-4 w-4" />
            Export
          </Button>
          {can('booking:booking:create') && (
            <Button variant="quiet" type="button"
              onClick={() => setShowCreate(true)}
              className="flex items-center gap-2 text-sm px-4 py-2 bg-brand-500 text-white rounded-xl hover:bg-brand-600 transition-colors shadow-sm"
            >
              <Plus className="h-4 w-4" />
              New booking
            </Button>
          )}
        </div>
      </div>

      {/* Stats */}
      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <StatCard label="Confirmed" Icon={CheckCircle2} value={stats.byStatus?.CONFIRMED ?? 0} color="text-green-800" />
          <StatCard label="Partially paid" Icon={Clock}   value={stats.byStatus?.PARTIALLY_PAID ?? 0} color="text-yellow-800" />
          <StatCard label="Draft"     Icon={FileEdit}     value={stats.byStatus?.DRAFT ?? 0}     color="text-gray-600" />
          <StatCard label="Cancelled" Icon={XCircle}      value={stats.byStatus?.CANCELLED ?? 0} color="text-red-700" />
        </div>
      )}

      {/* Search + Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex items-center gap-2 bg-white border border-gray-500 rounded-xl px-3 py-2.5 w-full sm:w-72 focus-within:border-brand-300 transition-colors">
          <Search className="h-4 w-4 text-gray-600 shrink-0" />
          <Input aria-label="Search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search bookings..."
            className="text-sm bg-transparent flex-1 outline-none border-0 p-0 min-h-0 placeholder:text-gray-600"
          />
        </div>
        <div className="flex gap-1.5 flex-wrap">
          {FILTERS.map((f) => (
            <Button variant="quiet" type="button"
              key={f}
              aria-pressed={statusFilter === f}
              onClick={() => { setStatusFilter(f); setPage(1); }}
              className={cn(
                'text-xs px-3 py-1.5 rounded-full border transition-all font-medium',
                statusFilter === f
                  ? 'bg-brand-500 text-white border-brand-500 shadow-sm'
                  : 'border-gray-200 text-gray-600 hover:border-gray-300 hover:text-gray-700',
              )}
            >
              {f === 'ALL' ? 'All Bookings' : STATUS[f]?.label ?? f}
            </Button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        {isLoading ? (
          <div className="divide-y divide-gray-50">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="flex items-center gap-4 px-5 py-3.5 animate-pulse">
                <div className="w-10 h-10 rounded-xl bg-gray-100" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-36 bg-gray-100 rounded" />
                  <div className="h-3 w-24 bg-gray-100 rounded" />
                </div>
                <div className="h-6 w-20 bg-gray-100 rounded-full" />
                <div className="h-4 w-24 bg-gray-100 rounded" />
              </div>
            ))}
          </div>
        ) : (
          <>
            <div role="region" aria-label="Scrollable records" tabIndex={0} className="max-w-full overflow-x-auto"><table className="w-full">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200">
                  <th className="text-left text-xs font-semibold text-gray-600 px-5 py-3">Booking</th>
                  <th className="text-left text-xs font-semibold text-gray-600 px-5 py-3">Status</th>
                  <th className="text-left text-xs font-semibold text-gray-600 px-5 py-3 hidden md:table-cell">Package</th>
                  <th className="text-left text-xs font-semibold text-gray-600 px-5 py-3 hidden lg:table-cell">Amount</th>
                  <th className="text-left text-xs font-semibold text-gray-600 px-5 py-3 hidden xl:table-cell">Date</th>
                  <th className="text-right text-xs font-semibold text-gray-600 px-5 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-20 text-center">
                      <BookOpen className="h-10 w-10 mx-auto mb-3 text-gray-300" />
                      <p className="text-sm text-gray-600">{search || statusFilter !== 'ALL' ? 'No bookings match your search or filter' : 'No bookings yet'}</p>
                    </td>
                  </tr>
                ) : items.map((b: any) => {
                  const cfg = STATUS[b.status] ?? { label: b.status, color: 'bg-gray-100 text-gray-600', dot: 'bg-gray-400' };
                  const amt = b.totalAmountCents != null ? formatAmount(b.totalAmountCents, b.currency) : '—';
                  const pilgrimName = `${b.pilgrims?.length ?? 0} pilgrim${(b.pilgrims?.length ?? 0) === 1 ? '' : 's'}`;
                  return (
                    <tr key={b.id} onClick={() => router.push(`/bookings/${b.id}`)} className="hover:bg-gray-50/60 transition-colors cursor-pointer">
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-xl bg-brand-50 flex items-center justify-center text-brand-600 text-xs font-bold shrink-0">
                            {b.bookingRef?.slice(0, 2) ?? 'BK'}
                          </div>
                          <div>
                            <p className="text-sm font-semibold text-gray-800">{b.bookingRef ?? b.id?.slice(0, 8)}</p>
                            <p className="text-xs text-gray-600">{pilgrimName}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <span className={cn('inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium', cfg.color)}>
                          <span className={cn('w-1.5 h-1.5 rounded-full', cfg.dot)} />
                          {cfg.label}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 hidden md:table-cell">
                        <p className="text-sm text-gray-700">{b.package?.name ?? '—'}</p>
                        <p className="text-xs text-gray-600">{b.package?.tripType ?? ''}</p>
                      </td>
                      <td className="px-5 py-3.5 hidden lg:table-cell">
                        <p className="text-sm font-semibold text-gray-800">{amt}</p>
                      </td>
                      <td className="px-5 py-3.5 hidden xl:table-cell">
                        <p className="text-sm text-gray-600">{b.createdAt ? new Date(b.createdAt).toLocaleDateString() : '—'}</p>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                          <Button variant="quiet" type="button" onClick={(e) => { e.stopPropagation(); setViewBooking(b); }} title="View" aria-label={`View booking ${b.bookingRef ?? b.id?.slice(0, 8)}`} className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors">
                            <Eye className="h-3.5 w-3.5 text-gray-600" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between px-5 py-3 border-t border-gray-200">
                <p className="text-xs text-gray-600">Page {page} of {totalPages} · {total.toLocaleString()} results</p>
                <div className="flex gap-1.5">
                  <Button variant="quiet" type="button" onClick={() => setPage(Math.max(1, page - 1))} disabled={page === 1} className="text-xs px-3 py-1.5 border border-gray-200 rounded-lg disabled:opacity-40 hover:bg-gray-50 transition-colors">Prev</Button>
                  <Button variant="quiet" type="button" onClick={() => setPage(page + 1)} disabled={page >= totalPages} className="text-xs px-3 py-1.5 border border-gray-200 rounded-lg disabled:opacity-40 hover:bg-gray-50 transition-colors">Next</Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {showCreate && (
        <NewBookingModal
          onClose={() => setShowCreate(false)}
          onCreate={async (dto) => {
            try {
              await createBooking.mutateAsync(dto);
              toast.success('Booking created');
              setShowCreate(false);
              refetch();
            } catch (e: any) {
              toast.error(apiErrorMessage(e, 'The booking could not be created. Try again.'));
            }
          }}
          pending={createBooking.isPending}
        />
      )}

      {viewBooking && (
        <BookingDetailModal booking={viewBooking} onClose={() => setViewBooking(null)} />
      )}
    </div>
  );
}

function BookingDetailModal({ booking, onClose }: { booking: any; onClose: () => void }) {
  const fmt = (cents: any) => (cents != null ? formatAmount(cents, booking.currency ?? 'SAR') : '—');
  return (
    <ModalSurface title={booking.bookingRef ?? booking.id?.slice(0, 8)} onClose={onClose}   >
      <div className="bg-white rounded-xl w-full max-w-lg p-6 shadow-xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-lg font-bold text-gray-900">{booking.bookingRef ?? booking.id?.slice(0, 8)}</h2>
            <p className="text-xs text-gray-600 mt-0.5">{booking.status?.replace(/_/g, ' ')}</p>
          </div>
          <Button variant="quiet" type="button" aria-label="Close dialog" onClick={onClose} className="p-1.5 hover:bg-gray-100 rounded-lg">
            <X className="h-4 w-4 text-gray-600" />
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          <div><p className="text-xs font-bold uppercase tracking-wide text-gray-600">Package</p><p className="text-gray-800 mt-0.5">{booking.package?.name ?? '—'}</p></div>
          <div><p className="text-xs font-bold uppercase tracking-wide text-gray-600">Status</p><p className="text-gray-800 mt-0.5">{booking.status?.replace(/_/g, ' ') ?? '—'}</p></div>
          <div><p className="text-xs font-bold uppercase tracking-wide text-gray-600">Total</p><p className="text-brand-700 font-bold mt-0.5">{fmt(booking.totalAmountCents)}</p></div>
          <div><p className="text-xs font-bold uppercase tracking-wide text-gray-600">Paid</p><p className="text-gray-800 mt-0.5">{fmt(booking.paidAmountCents)}</p></div>
          <div><p className="text-xs font-bold uppercase tracking-wide text-gray-600">Departure</p><p className="text-gray-800 mt-0.5">{booking.departureDate ? new Date(booking.departureDate).toLocaleDateString() : '—'}</p></div>
          <div><p className="text-xs font-bold uppercase tracking-wide text-gray-600">Return</p><p className="text-gray-800 mt-0.5">{booking.returnDate ? new Date(booking.returnDate).toLocaleDateString() : '—'}</p></div>
          <div><p className="text-xs font-bold uppercase tracking-wide text-gray-600">Created</p><p className="text-gray-800 mt-0.5">{booking.createdAt ? new Date(booking.createdAt).toLocaleDateString() : '—'}</p></div>
          <div><p className="text-xs font-bold uppercase tracking-wide text-gray-600">Pilgrims</p><p className="text-gray-800 mt-0.5">{booking.pilgrims?.length ?? 0} assigned</p></div>
          {booking.notes && (
            <div className="col-span-2 mt-2 pt-3 border-t border-gray-200">
              <p className="text-xs font-bold uppercase tracking-wide text-gray-600">Notes</p>
              <p className="text-sm text-gray-700 mt-1 whitespace-pre-line">{booking.notes}</p>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 mt-5">
          <Button variant="quiet" type="button" onClick={onClose} className="px-4 py-2 text-sm border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50">Close</Button>
        </div>
      </div>
    </ModalSurface>
  );
}

// ─── New Booking Modal ──────────────────────────────────────────────────────
function NewBookingModal({
  onClose, onCreate, pending,
}: {
  onClose: () => void;
  onCreate: (dto: any) => Promise<void>;
  pending: boolean;
}) {
  const packages = usePackages();
  const pilgrims = usePilgrims({ limit: 100 });
  // A deposit marks money as received, so only accounts that may record payments enter one (B2).
  const { can } = useCapabilities();
  const canRecordDeposit = can('finance:payment:process');

  const pkgList: any[] = Array.isArray(packages.data) ? packages.data : (packages.data as any)?.items ?? [];
  const pilgrimList: any[] = pilgrims.data?.items ?? [];

  const [packageId, setPackageId] = useState(pkgList[0]?.id ?? '');
  const [leadPilgrimId, setLeadPilgrimId] = useState(pilgrimList[0]?.id ?? '');
  const [travellers, setTravellers] = useState('1');
  const [customTotal, setCustomTotal] = useState('');
  const [depositAmount, setDepositAmount] = useState('');
  const [status, setStatus] = useState('DRAFT');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  // Auto-fill packageId / leadPilgrimId once data loads
  if (!packageId && pkgList[0]?.id) setPackageId(pkgList[0].id);
  if (!leadPilgrimId && pilgrimList[0]?.id) setLeadPilgrimId(pilgrimList[0].id);

  // The server prices a booking at the package's adult price per traveller unless a negotiated total is given.
  const pkg = pkgList.find((p) => p.id === packageId);
  const count = /^\d+$/.test(travellers) ? Math.max(1, Number(travellers)) : 1;
  const estimateCents = pkg ? Number(pkg.basePriceCents ?? 0) * count : 0;
  const currency = pkg?.currency ?? 'SAR';
  const totalCents = customTotal.trim() ? parseMajorToCents(customTotal) : estimateCents;

  const submit = async () => {
    if (inFlight.current || pending) return;
    if (!packageId || !leadPilgrimId) return setError('Choose a package and a lead pilgrim.');
    if (!/^\d+$/.test(travellers) || Number(travellers) < 1 || Number(travellers) > 500) return setError('Enter the number of travellers (1–500).');
    if (totalCents === null || totalCents <= 0) return setError('The total must be an amount greater than zero, such as 25000 or 25000.50.');
    const depositCents = canRecordDeposit && depositAmount.trim() ? parseMajorToCents(depositAmount) : 0;
    if (depositCents === null) return setError('Enter the deposit as an amount such as 5000 or 5000.50.');
    if (depositCents > totalCents) return setError('The deposit cannot be more than the total.');
    setError(null);
    inFlight.current = true;
    try {
      await onCreate({
        packageId,
        leadPilgrimId,
        paxAdult: Number(travellers),
        ...(customTotal.trim() ? { totalAmount: centsToMajor(totalCents) } : {}),
        depositAmount: depositCents ? centsToMajor(depositCents) : undefined,
        currency,
        status,
        notes: notes.trim() || undefined,
      });
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <ModalSurface title="New booking" onClose={onClose}   >
      <div className="bg-white rounded-xl w-full max-w-md p-5 shadow-xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold text-gray-900">New booking</h2>
          <Button variant="quiet" type="button" aria-label="Close dialog" onClick={onClose} className="p-1.5 hover:bg-gray-100 rounded-lg">
            <X className="h-4 w-4 text-gray-600" />
          </Button>
        </div>

        {pkgList.length === 0 ? (
          <p className="text-sm text-gray-600 py-6 text-center">
            No packages found. Create a package first from the operator setup.
          </p>
        ) : pilgrimList.length === 0 ? (
          <p className="text-sm text-gray-600 py-6 text-center">
            No pilgrims found. Add at least one pilgrim before booking.
          </p>
        ) : (
          <div className="space-y-3">
            <label className="block">
              <span className="block text-xs font-semibold text-gray-600 mb-1">Package *</span>
              <Select
                value={packageId}
                onChange={(e) => setPackageId(e.target.value)}
                className="w-full text-sm px-3 py-2.5 border border-gray-200 rounded-lg outline-none bg-white"
              >
                {pkgList.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </Select>
            </label>
            <label className="block">
              <span className="block text-xs font-semibold text-gray-600 mb-1">Lead pilgrim *</span>
              <Select
                value={leadPilgrimId}
                onChange={(e) => setLeadPilgrimId(e.target.value)}
                className="w-full text-sm px-3 py-2.5 border border-gray-200 rounded-lg outline-none bg-white"
              >
                {pilgrimList.map((p) => (
                  <option key={p.id} value={p.id}>
                    {[p.firstNameEn, p.lastNameEn].filter(Boolean).join(' ') || p.id.slice(0, 8)}
                  </option>
                ))}
              </Select>
            </label>
            <label className="block">
              <span className="block text-xs font-semibold text-gray-600 mb-1">Travellers priced at the package rate *</span>
              <Input inputMode="numeric" value={travellers} onChange={(e) => setTravellers(e.target.value)} className="w-full text-sm px-3 py-2.5 border border-gray-500 rounded-lg outline-none" />
            </label>
            <p className="text-xs text-gray-600">
              Package price: {pkg ? formatAmount(pkg.basePriceCents, currency) : '—'} × {count} ={' '}
              <span className="font-semibold text-gray-900">{formatAmount(estimateCents, currency)}</span> (calculated by the server)
            </p>
            <div className={canRecordDeposit ? 'grid grid-cols-1 gap-3 sm:grid-cols-2' : 'grid grid-cols-1 gap-3'}>
              <label className="block">
                <span className="block text-xs font-semibold text-gray-600 mb-1">Negotiated total ({currency}, optional)</span>
                <Input
                  inputMode="decimal"
                  value={customTotal}
                  onChange={(e) => setCustomTotal(e.target.value)}
                  placeholder={(estimateCents / 100).toFixed(2)}
                  className="w-full text-sm px-3 py-2.5 border border-gray-200 rounded-lg outline-none"
                />
              </label>
              {canRecordDeposit && (
                <label className="block">
                  <span className="block text-xs font-semibold text-gray-600 mb-1">Deposit received ({currency})</span>
                  <Input inputMode="decimal" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} placeholder="0.00" className="w-full text-sm px-3 py-2.5 border border-gray-500 rounded-lg outline-none" />
                </label>
              )}
            </div>
            <label className="block">
              <span className="block text-xs font-semibold text-gray-600 mb-1">Status</span>
              <Select  value={status} onChange={(e) => setStatus(e.target.value)} className="w-full text-sm px-3 py-2.5 border border-gray-500 rounded-lg outline-none bg-white">
                <option value="DRAFT">Draft / enquiry</option>
                <option value="CONFIRMED">Confirmed</option>
                <option value="VISA_PROCESSING">Visa processing</option>
              </Select>
            </label>
            <p className="text-xs text-gray-600">
              {canRecordDeposit
                ? 'A deposit moves the booking to partially or fully paid automatically; later payments are taken on the booking’s invoice.'
                : 'Payments are recorded on the booking’s invoice by a team member who may take payments.'}
            </p>
            <label className="block">
              <span className="block text-xs font-semibold text-gray-600 mb-1">Notes</span>
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={2}
                placeholder="Special requests…"
                className="w-full text-sm px-3 py-2.5 border border-gray-200 rounded-lg outline-none resize-none"
              />
            </label>
          </div>
        )}

        {error && (
          <p role="alert" className="mt-3 text-sm text-red-700">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 mt-5">
          <Button variant="quiet" type="button" onClick={onClose} disabled={pending} className="px-4 py-2 text-sm border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50 disabled:opacity-50">Cancel</Button>
          <Button variant="quiet" type="button"
            onClick={submit}
            disabled={pending || !packageId || !leadPilgrimId}
            className="flex items-center gap-2 px-4 py-2 text-sm bg-brand-500 hover:bg-brand-600 text-white rounded-lg disabled:opacity-50 shadow-sm"
          >
            {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Create booking
          </Button>
        </div>
      </div>
    </ModalSurface>
  );
}
