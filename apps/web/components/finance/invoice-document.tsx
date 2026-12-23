'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { COMPANY } from '@/lib/company';
import { formatAmount } from './money';

const ADDRESS_ORDER = ['line1', 'line2', 'street', 'district', 'city', 'region', 'state', 'postalCode', 'country'];

/**
 * issuedToAddress is a JSONB column: older rows hold a plain string, seeded
 * ones hold { line1, city, country, ... }. Rendering the object directly
 * threw "Objects are not valid as a React child", so flatten whatever arrives
 * (the customer's email is shown on its own line).
 */
export function formatAddress(address: unknown): string {
  if (!address) return '';
  if (typeof address === 'string') return address;
  if (typeof address === 'object') {
    // The database does not keep the order the address was typed in.
    const rank = (key: string) => (ADDRESS_ORDER.includes(key) ? ADDRESS_ORDER.indexOf(key) : ADDRESS_ORDER.length);
    return Object.entries(address as Record<string, unknown>)
      .filter(([k, v]) => k !== 'email' && (typeof v === 'number' || (typeof v === 'string' && v.trim())))
      .sort(([a], [b]) => rank(a) - rank(b))
      .map(([, v]) => v)
      .join(', ');
  }
  return String(address);
}

/** Issue and due dates are calendar days, so they are read in UTC and never shift with the reader's time zone. */
export function invoiceDay(value?: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export interface InvoiceLine {
  description: string;
  quantity: number | null;
  unitCents: number | null;
  totalCents: number | null;
}

/** Line items were saved in cents or in whole currency units, depending on where the invoice was made. */
export function invoiceLines(items: unknown): InvoiceLine[] {
  if (!Array.isArray(items)) return [];
  const cents = (inCents: unknown, major: unknown): number | null => {
    if (inCents !== undefined && inCents !== null) return Number(inCents);
    if (major !== undefined && major !== null) return Math.round(Number(major) * 100);
    return null;
  };
  return items.map((item: any) => {
    const quantity = item?.qty ?? item?.quantity;
    const unitCents = cents(item?.unitPriceCents, item?.unitPrice);
    return {
      description: String(item?.description ?? 'Item'),
      quantity: quantity === undefined || quantity === null ? null : Number(quantity),
      unitCents,
      totalCents:
        cents(item?.totalCents, item?.total) ??
        (unitCents === null ? null : Math.round(unitCents * Number(quantity ?? 1))),
    };
  });
}

const TITLES: Record<string, string> = { CREDIT_NOTE: 'Credit note', VENDOR: 'Supplier invoice' };

/** What the reader must know before paying or filing it. */
const STATUS_NOTES: Record<string, string> = {
  DRAFT: 'Draft. This invoice has not been issued yet.',
  CANCELLED: 'Cancelled. Do not pay this invoice.',
  VOID: 'Void. Do not pay this invoice.',
  PAID: 'Paid in full.',
};

/** The invoice as one printable page. Names can be Arabic, so each one sets its own direction. */
export function InvoiceDocument({ inv }: { inv: any }) {
  const currency = inv.currency ?? 'SAR';
  const total = Number(inv.totalCents ?? 0);
  const paid = Number(inv.paidCents ?? 0);
  const lines = invoiceLines(inv.lineItems);
  const issuer = inv.issuer ?? {};
  const address = formatAddress(inv.issuedToAddress);
  const closed = ['CANCELLED', 'VOID'].includes(String(inv.status));
  const note = STATUS_NOTES[String(inv.status)];

  return (
    <article className="bg-white p-2 text-sm text-gray-900" aria-label="Printable invoice">
      <header className="flex items-start justify-between gap-8 border-b border-gray-300 pb-5">
        <div className="min-w-0">
          <p dir="auto" className="text-xl font-bold">{issuer.name ?? 'Your operator'}</p>
          {issuer.nameAr && issuer.nameAr !== issuer.name && (
            <p dir="rtl" lang="ar" className="text-left text-lg font-semibold">{issuer.nameAr}</p>
          )}
          <p className="mt-1 text-gray-700">
            {[issuer.email, issuer.phone, issuer.website].filter(Boolean).join(' · ')}
          </p>
          {issuer.licenseNumber && <p className="text-gray-700">Licence {issuer.licenseNumber}</p>}
        </div>
        <div className="shrink-0 text-right">
          <h1 className="text-2xl font-bold">{TITLES[String(inv.type)] ?? 'Invoice'}</h1>
          <p className="font-medium">{inv.invoiceRef}</p>
        </div>
      </header>

      {note && <p className="mt-4 border border-gray-400 px-3 py-2 font-semibold">{note}</p>}

      <section className="mt-5 grid grid-cols-2 gap-8">
        <div>
          <h2 className="font-semibold text-gray-700">{inv.type === 'VENDOR' ? 'Supplier' : 'Billed to'}</h2>
          <p dir="auto" className="text-left font-medium">{inv.issuedToName ?? '—'}</p>
          {inv.issuedToEmail && <p>{inv.issuedToEmail}</p>}
          {address && <p dir="auto" className="whitespace-pre-wrap text-left">{address}</p>}
        </div>
        <dl className="grid grid-cols-2 content-start gap-y-1">
          <dt className="text-gray-700">Issue date</dt>
          <dd className="text-right">{invoiceDay(inv.issuedAt)}</dd>
          <dt className="text-gray-700">Due date</dt>
          <dd className="text-right">{invoiceDay(inv.dueAt)}</dd>
          <dt className="text-gray-700">Currency</dt>
          <dd className="text-right">{currency}</dd>
        </dl>
      </section>

      {lines.length > 0 && (
        <table className="mt-6 w-full border-collapse">
          <thead>
            <tr className="border-b border-gray-400 text-left">
              <th className="py-2 pr-3">Description</th>
              <th className="px-3 py-2 text-right">Quantity</th>
              <th className="px-3 py-2 text-right">Unit price</th>
              <th className="py-2 pl-3 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, i) => (
              <tr key={i} className="break-inside-avoid border-b border-gray-200 align-top">
                <td className="py-2 pr-3"><bdi>{line.description}</bdi></td>
                <td className="px-3 py-2 text-right">{line.quantity ?? '—'}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{formatAmount(line.unitCents ?? NaN, currency)}</td>
                <td className="whitespace-nowrap py-2 pl-3 text-right">{formatAmount(line.totalCents ?? NaN, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <dl className="ml-auto mt-5 grid w-80 max-w-full break-inside-avoid grid-cols-2 gap-y-1">
        <dt>Subtotal</dt>
        <dd className="text-right">{formatAmount(inv.subtotalCents, currency)}</dd>
        <dt>Tax</dt>
        <dd className="text-right">{formatAmount(inv.taxCents, currency)}</dd>
        {Number(inv.discountCents) > 0 && (
          <>
            <dt>Discount</dt>
            <dd className="text-right">-{formatAmount(inv.discountCents, currency)}</dd>
          </>
        )}
        <dt className="border-t border-gray-400 pt-1 font-bold">Total</dt>
        <dd className="border-t border-gray-400 pt-1 text-right font-bold">{formatAmount(total, currency)}</dd>
        <dt>Paid</dt>
        <dd className="text-right">{formatAmount(paid, currency)}</dd>
        <dt className="font-bold">Amount due</dt>
        <dd className="text-right font-bold">{formatAmount(closed ? 0 : Math.max(0, total - paid), currency)}</dd>
      </dl>

      {inv.notes && (
        <section className="mt-6 break-inside-avoid">
          <h2 className="font-semibold text-gray-700">Notes</h2>
          <p className="whitespace-pre-wrap [unicode-bidi:plaintext]">{inv.notes}</p>
        </section>
      )}

      <footer className="mt-10 border-t border-gray-300 pt-3 text-xs text-gray-700">
        Issued by <bdi>{issuer.name ?? 'your operator'}</bdi> using Umrah Connect, a product of {COMPANY.legalName}.
      </footer>
    </article>
  );
}

/**
 * Holds the invoice beside the app, hidden on screen. When the page is printed
 * or saved as a PDF, globals.css shows this and hides everything else.
 */
export function PrintableInvoice({ inv }: { inv: any }) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  if (!ready) return null;
  return createPortal(
    <div className="print-document" aria-hidden="true"><InvoiceDocument inv={inv} /></div>,
    document.body,
  );
}

/** Opens the print dialog. Browsers suggest the page title as the PDF's file name. */
export function printInvoice(invoiceRef: string) {
  const title = document.title;
  document.title = invoiceRef;
  window.addEventListener('afterprint', () => { document.title = title; }, { once: true });
  window.print();
}
