'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { Button, LoadingState } from '@/components/ui/system';
import { apiClient } from '@/lib/api';
import { apiErrorMessage } from '@/lib/api-error';
import { COMPANY } from '@/lib/company';
import { invoiceDay, printInvoice } from '@/components/finance/invoice-document';
import { formatAmount } from '@/components/finance/money';

export interface ReceiptEntry {
  kind: 'PAYMENT' | 'HELD_PAYMENT' | 'REFUND' | 'REFUND_FAILED' | 'DISPUTE_LOST';
  at: string;
  amountCents: number;
  currency: string;
}

export interface BookingReceipt {
  bookingId: string;
  reference: string;
  bookedAt: string;
  listingName: string;
  startDate: string | null;
  endDate: string | null;
  partySize: number;
  customerName: string;
  seller: { name: string; organizationName: string | null };
  currency: string;
  totalCents: number;
  paidCents: number;
  refundedCents: number;
  heldCents: number;
  entries: ReceiptEntry[];
}

const ENTRY_LABEL: Record<ReceiptEntry['kind'], string> = {
  PAYMENT: 'Card payment',
  HELD_PAYMENT: 'Card payment on hold, not used for this booking',
  REFUND: 'Refund',
  REFUND_FAILED: 'Refund that did not go through',
  DISPUTE_LOST: 'Returned by your bank after a dispute',
};

/** Money that went back to the traveler is shown with a minus sign. */
export const entryAmount = (e: Pick<ReceiptEntry, 'kind' | 'amountCents' | 'currency'>) =>
  `${e.kind === 'REFUND' || e.kind === 'DISPUTE_LOST' ? '−' : ''}${formatAmount(e.amountCents, e.currency)}`;

/** There is something to put on a receipt as soon as any money was taken, also when all of it went back. */
export function hasReceipt(b: { paidCents?: number; refundedCents?: number; lostCents?: number; heldCents?: number; heldRefundedCents?: number }): boolean {
  return [b.paidCents, b.refundedCents, b.lostCents, b.heldCents, b.heldRefundedCents].some((cents) => Number(cents ?? 0) > 0);
}

/** A receipt for money already paid. It is not a tax invoice and says so. */
export function ReceiptDocument({ receipt: r }: { receipt: BookingReceipt }) {
  const { name, organizationName } = r.seller;
  return (
    <article className="bg-white text-sm text-gray-900" aria-label="Payment receipt">
      <header className="flex items-start justify-between gap-6 border-b border-gray-300 pb-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-gray-700">Seller</p>
          <p dir="auto" className="text-left text-lg font-bold">{name}</p>
          {organizationName && organizationName !== name && <p dir="auto" className="text-left text-gray-700">{organizationName}</p>}
        </div>
        <div className="shrink-0 text-right">
          <p className="text-lg font-bold">Payment receipt</p>
          <p className="font-medium">{r.reference}</p>
        </div>
      </header>

      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-gray-700">Booking</dt>
        <dd className="text-right"><bdi>{r.listingName}</bdi></dd>
        <dt className="text-gray-700">Booked by</dt>
        <dd className="text-right"><bdi>{r.customerName}</bdi></dd>
        <dt className="text-gray-700">Booked on</dt>
        <dd className="text-right">{invoiceDay(r.bookedAt)}</dd>
        {r.startDate && (
          <>
            <dt className="text-gray-700">Dates</dt>
            <dd className="text-right">{invoiceDay(r.startDate)}{r.endDate ? ` to ${invoiceDay(r.endDate)}` : ''}</dd>
          </>
        )}
        <dt className="text-gray-700">People</dt>
        <dd className="text-right">{r.partySize}</dd>
        <dt className="text-gray-700">Currency</dt>
        <dd className="text-right">{r.currency}</dd>
      </dl>

      <table className="mt-5 w-full border-collapse">
        <thead>
          <tr className="border-b border-gray-400 text-left">
            <th className="py-2 pr-3">Date</th>
            <th className="px-3 py-2">What happened</th>
            <th className="py-2 pl-3 text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          {r.entries.map((e, i) => (
            <tr key={i} className="break-inside-avoid border-b border-gray-200 align-top">
              <td className="whitespace-nowrap py-2 pr-3">{new Date(e.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</td>
              <td className="px-3 py-2">{ENTRY_LABEL[e.kind]}</td>
              <td className="whitespace-nowrap py-2 pl-3 text-right">{entryAmount(e)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <dl className="ml-auto mt-4 grid w-72 max-w-full break-inside-avoid grid-cols-2 gap-y-1">
        <dt>Booking price</dt>
        <dd className="text-right">{formatAmount(r.totalCents, r.currency)}</dd>
        {r.refundedCents > 0 && (
          <>
            <dt>Refunded</dt>
            <dd className="text-right">{formatAmount(r.refundedCents, r.currency)}</dd>
          </>
        )}
        <dt className="border-t border-gray-400 pt-1 font-bold">Paid after refunds</dt>
        <dd className="border-t border-gray-400 pt-1 text-right font-bold" data-testid="receipt-paid">{formatAmount(r.paidCents, r.currency)}</dd>
      </dl>

      <footer className="mt-6 border-t border-gray-300 pt-3 text-xs text-gray-700">
        This is a payment receipt, not a tax invoice. Paid through Umrah Connect, a product of {COMPANY.legalName}.
      </footer>
    </article>
  );
}

/** Loads one receipt, shows it, and prints or saves it as a PDF (globals.css prints only .print-document). */
export function ReceiptView({ bookingId }: { bookingId: string }) {
  const { data, error, isLoading } = useQuery({
    queryKey: ['payments', 'receipt', bookingId],
    queryFn: async () => (await apiClient.get(`/payments/receipts/${encodeURIComponent(bookingId)}`)).data.data as BookingReceipt,
    // Refunds arrive while the page is open elsewhere: never show an earlier copy as the current one.
    staleTime: 0,
  });
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  if (isLoading) return <LoadingState label="Loading the receipt…" />;
  if (!data) return <p role="alert" className="text-sm text-red-700">{apiErrorMessage(error, 'The receipt could not be loaded.')}</p>;
  return (
    <>
      <ReceiptDocument receipt={data} />
      <div className="mt-4 flex justify-end">
        <Button variant="secondary" onClick={() => printInvoice(`Receipt ${data.reference}`)}>
          <Printer aria-hidden="true" className="h-4 w-4" /> Print or save as PDF
        </Button>
      </div>
      {ready && createPortal(<div className="print-document" aria-hidden="true"><ReceiptDocument receipt={data} /></div>, document.body)}
    </>
  );
}
