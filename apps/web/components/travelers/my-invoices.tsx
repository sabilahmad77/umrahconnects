'use client';

import Link from 'next/link';
import { Receipt } from 'lucide-react';
import { Badge, Button, Card, LoadingState, QueryFailure } from '@/components/ui/system';
import { formatAmount } from '@/components/finance/money';
import { useMyInvoices, type TravelerInvoiceSummary } from '@/hooks/use-traveler-invoices';
import { formatDate, travelerInvoiceStatus } from './link-presentation';

/** Invoices the traveler's organizers issued to them, on the travel plan. Read only. */
export function MyInvoices() {
  const { data, isLoading, error, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } = useMyInvoices();
  // A page shifts when a new invoice arrives between two reads; each one is shown once.
  const invoices = [...new Map((data?.pages ?? []).flatMap((p) => p.items).map((i) => [i.id, i])).values()];
  return (
    <section id="my-invoices" aria-labelledby="my-invoices-title" className="space-y-3">
      <h2 id="my-invoices-title" className="inline-flex items-center gap-2 text-sm font-bold text-gray-900">
        <Receipt aria-hidden="true" className="h-4 w-4 text-brand-500" /> Invoices from your travel organizers
      </h2>
      {error && !data ? (
        <QueryFailure error={error} onRetry={() => { void refetch(); }} />
      ) : isLoading || !data ? (
        <Card><LoadingState label="Loading your invoices…" /></Card>
      ) : invoices.length === 0 ? (
        <Card><p className="text-sm text-gray-600">No invoice has been issued to you yet. Once a linked travel organizer issues one to you, it appears here.</p></Card>
      ) : (
        <>
          <ul className="space-y-2">
            {invoices.map((inv) => <li key={inv.id}><InvoiceRow inv={inv} /></li>)}
          </ul>
          {error && <QueryFailure error={error} onRetry={() => { void fetchNextPage(); }} />}
          {hasNextPage && !error && <Button variant="secondary" busy={isFetchingNextPage} onClick={() => { void fetchNextPage(); }}>Show more invoices</Button>}
        </>
      )}
    </section>
  );
}

/** Pure: one invoice, with what is paid and still due. */
export function InvoiceRow({ inv }: { inv: TravelerInvoiceSummary }) {
  const status = travelerInvoiceStatus(inv);
  return (
    <Link href={`/travel-plan/invoices/${inv.id}`} className="block rounded-xl border border-gray-200 bg-white p-3 transition-all hover:border-brand-200 hover:shadow-sm">
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-gray-900">{inv.invoiceRef}</span>
          <span className="block text-xs text-gray-600"><bdi>{inv.organization.name}</bdi> · for <bdi>{inv.traveler.name}</bdi></span>
        </span>
        <Badge tone={status.tone}>{status.label}</Badge>
      </span>
      <span className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-gray-600">
        <span>Total {formatAmount(inv.totalCents, inv.currency)} · Paid {formatAmount(inv.paidCents, inv.currency)}</span>
        <span className="text-sm font-bold text-gray-900">
          {inv.dueCents > 0 ? `${formatAmount(inv.dueCents, inv.currency)} due${inv.dueAt ? ` by ${formatDate(inv.dueAt)}` : ''}` : 'Nothing due'}
        </span>
      </span>
    </Link>
  );
}
