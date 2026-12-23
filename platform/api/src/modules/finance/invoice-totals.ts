import { Prisma } from '@prisma/client';
import { byCurrencyOrder, currencyCode } from '../../common/currency';
import { saudiToday } from '../../common/saudi-time';

/** Invoices still waiting for money. */
export const OPEN_INVOICE_STATUSES = ['ISSUED', 'SENT', 'PARTIALLY_PAID', 'OVERDUE'] as const;

/**
 * Invoices the organization sends its customers. A supplier's invoice is money the organization
 * pays, and a credit note asks for none, so neither belongs in what was collected or is owed to it.
 */
export const CUSTOMER_INVOICE = { type: 'CUSTOMER' } as const;

/** Payments that came in: everything except what was recorded against a supplier's invoice or a credit note. */
export const INCOMING_PAYMENT = {
  OR: [{ invoiceId: null }, { invoice: CUSTOMER_INVOICE }],
} satisfies Prisma.PaymentWhereInput;

/** Past its due day (Saudi time) with money still owed, or marked overdue by hand. */
export const overdueInvoice = () =>
  ({
    OR: [
      { status: 'OVERDUE' },
      { status: { in: ['ISSUED', 'SENT', 'PARTIALLY_PAID'] }, dueAt: { lt: saudiToday() } },
    ],
  }) satisfies Prisma.InvoiceWhereInput;

/** The same rule for one invoice already read. */
export const isOverdueInvoice = (inv: { status: string; dueAt?: Date | null }) =>
  inv.status === 'OVERDUE' ||
  (['ISSUED', 'SENT', 'PARTIALLY_PAID'].includes(inv.status) && !!inv.dueAt && inv.dueAt < saudiToday());

export interface InvoiceTotals {
  currency: string;
  /** Received on invoices and still kept, whatever became of the invoice since. */
  collectedCents: number;
  /** Invoices paid in full. */
  paidCents: number;
  paidCount: number;
  /** Still owed on open invoices. */
  outstandingCents: number;
  outstandingCount: number;
  draftCents: number;
  draftCount: number;
}

/**
 * Customer invoice totals, one entry per currency, leading currency first (never empty). The one
 * source for the finance pages, the dashboards, the reports and the platform overview.
 */
export async function invoiceTotals(
  db: { invoice: Pick<Prisma.InvoiceDelegate, 'groupBy'> },
  where: Prisma.InvoiceWhereInput = {},
): Promise<InvoiceTotals[]> {
  const groups = await (db.invoice as Prisma.InvoiceDelegate).groupBy({
    by: ['status', 'currency'],
    where: { ...where, ...CUSTOMER_INVOICE },
    _sum: { totalCents: true, paidCents: true },
    _count: { _all: true },
  });
  const totals = new Map<string, InvoiceTotals>();
  const of = (currency: string) => {
    const row = totals.get(currency) ?? {
      currency, collectedCents: 0, paidCents: 0, paidCount: 0, outstandingCents: 0, outstandingCount: 0, draftCents: 0, draftCount: 0,
    };
    totals.set(currency, row);
    return row;
  };
  for (const g of groups) {
    const row = of(currencyCode(g.currency));
    const total = Number(g._sum.totalCents ?? 0);
    const paid = Number(g._sum.paidCents ?? 0);
    row.collectedCents += paid;
    if (g.status === 'PAID') {
      row.paidCents += total;
      row.paidCount += g._count._all;
    } else if (g.status === 'DRAFT') {
      row.draftCents += total;
      row.draftCount += g._count._all;
    } else if ((OPEN_INVOICE_STATUSES as readonly string[]).includes(g.status)) {
      row.outstandingCents += total - paid;
      row.outstandingCount += g._count._all;
    }
  }
  if (!totals.size) of('SAR');
  return [...totals.values()].sort((a, b) => byCurrencyOrder(a.currency, b.currency));
}
