'use client';

import Link from 'next/link';
import { ArrowLeft, Printer } from 'lucide-react';
import { Badge, Button, Card, LoadingState, QueryFailure, UnavailablePage } from '@/components/ui/system';
import { PrintableInvoice, invoiceDay, printInvoice } from '@/components/finance/invoice-document';
import { formatAmount } from '@/components/finance/money';
import { useMyInvoice, type TravelerInvoice } from '@/hooks/use-traveler-invoices';
import { travelerInvoiceStatus } from './link-presentation';

/** One invoice issued to the signed-in traveler. Nothing here can be changed or paid. */
export function MyInvoiceDetail({ id }: { id: string }) {
  const { data: inv, isLoading, error, refetch } = useMyInvoice(id);
  // An issued invoice disappears once the sender voids it, and the notice about it still leads here.
  if ((error as any)?.response?.status === 404) return <UnavailablePage title="Invoice unavailable"><p className="text-sm text-gray-700">This invoice is not available. It may have been cancelled or changed since you were told about it. Ask the organization that sent it.</p></UnavailablePage>;
  if (error) return <UnavailablePage title="Invoice unavailable"><QueryFailure error={error} onRetry={() => { void refetch(); }} /></UnavailablePage>;
  if (isLoading || !inv) return <LoadingState label="Loading invoice…" />;
  return (
    <div className="space-y-5 pb-10">
      <Link href="/travel-plan#my-invoices" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-brand-700"><ArrowLeft aria-hidden="true" className="h-4 w-4" /> My travel plan</Link>
      <MyInvoiceView inv={inv} />
      <Button variant="secondary" onClick={() => printInvoice(inv.invoiceRef)}><Printer aria-hidden="true" className="h-4 w-4" /> Print or save as PDF</Button>
      <PrintableInvoice inv={inv} />
    </div>
  );
}

/** Pure: props in, markup out. */
export function MyInvoiceView({ inv }: { inv: TravelerInvoice }) {
  const status = travelerInvoiceStatus(inv);
  const money = (cents: number | null) => (cents === null ? '—' : formatAmount(cents, inv.currency));
  const { issuer } = inv;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-gray-900">Invoice {inv.invoiceRef}</h1>
          <p className="text-sm text-gray-600">From <bdi>{inv.organization.name}</bdi> · for <bdi>{inv.traveler.name}</bdi></p>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>

      <Card>
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Amount label="Total" value={money(inv.totalCents)} />
          <Amount label="Paid" value={money(inv.paidCents)} />
          <Amount label="Still due" value={money(inv.dueCents)} strong />
        </dl>
      </Card>

      <Card>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <Detail label="Billed to" value={inv.issuedToName ?? '—'} />
          <Detail label="Issue date" value={invoiceDay(inv.issuedAt)} />
          <Detail label="Due date" value={invoiceDay(inv.dueAt)} />
          {inv.bookingRef && <Detail label="Booking" value={inv.bookingRef} />}
        </dl>
      </Card>

      <Card className="space-y-3">
        <h2 className="text-sm font-bold text-gray-900">What this invoice covers</h2>
        {inv.lineItems.length > 0 && (
          <ul className="divide-y divide-gray-100">
            {inv.lineItems.map((line, i) => (
              <li key={i} className="flex items-start justify-between gap-4 py-2 text-sm">
                <span className="min-w-0 break-words text-gray-800"><bdi>{line.description}</bdi>{line.quantity !== null && <span className="text-gray-600"> × {line.quantity}</span>}</span>
                <span className="shrink-0 font-medium text-gray-900">{money(line.totalCents)}</span>
              </li>
            ))}
          </ul>
        )}
        <dl className="ml-auto grid max-w-xs grid-cols-2 gap-y-1 text-sm">
          <dt className="text-gray-600">Subtotal</dt><dd className="text-right">{money(inv.subtotalCents)}</dd>
          <dt className="text-gray-600">Tax</dt><dd className="text-right">{money(inv.taxCents)}</dd>
          {inv.discountCents > 0 && <><dt className="text-gray-600">Discount</dt><dd className="text-right">-{money(inv.discountCents)}</dd></>}
          <dt className="font-semibold">Total</dt><dd className="text-right font-semibold">{money(inv.totalCents)}</dd>
        </dl>
      </Card>

      <Card className="space-y-2">
        <h2 className="text-sm font-bold text-gray-900">{inv.dueCents > 0 ? 'How to pay, or ask about this invoice' : 'Questions about this invoice'}</h2>
        <p className="text-sm text-gray-600">
          {inv.dueCents > 0 ? 'This page only shows the invoice. Pay ' : 'Contact '}<bdi>{issuer.name}</bdi>{inv.dueCents > 0 ? ' directly, as agreed with them. Payments appear here once they record them.' : ' directly.'}
        </p>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {issuer.phone && <li><a className="inline-flex min-h-11 items-center font-semibold text-brand-700 underline" href={`tel:${issuer.phone.replace(/[^\d+]/g, '')}`}><bdi dir="ltr">{issuer.phone}</bdi></a></li>}
          {issuer.email && <li><a className="inline-flex min-h-11 items-center break-all font-semibold text-brand-700 underline" href={`mailto:${issuer.email}`}>{issuer.email}</a></li>}
        </ul>
      </Card>
    </div>
  );
}

function Amount({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <div><dt className="text-xs font-semibold text-gray-600">{label}</dt><dd className={strong ? 'text-xl font-bold text-gray-900' : 'text-lg font-semibold text-gray-800'}>{value}</dd></div>;
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><dt className="text-xs font-semibold text-gray-600">{label}</dt><dd className="break-words font-medium text-gray-900"><bdi>{value}</bdi></dd></div>;
}
