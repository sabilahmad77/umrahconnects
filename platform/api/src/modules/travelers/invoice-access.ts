import { Prisma } from '@prisma/client';
import { CUSTOMER_INVOICE, OPEN_INVOICE_STATUSES } from '../finance/invoice-totals';

/**
 * Which invoices belong to a traveler (D-022). One rule, used both to show a traveler their
 * invoices and to tell the organization who sees an invoice:
 *
 *  1. the traveler named on the invoice (`pilgrimId`), and nobody else;
 *  2. when no traveler is named, the only traveler of the invoiced booking. A booking made for
 *     more people, or sold through a sub-agent, has no obvious payer, so nobody sees its
 *     invoice until the organization names one.
 *
 * A booking does not record who leads it, and the order of its travelers means nothing, so
 * neither is ever used to guess.
 */

/** Issued to a customer. A draft, and a cancelled or void invoice (which may never have been issued), stays inside. */
export const SHOWN_INVOICE = {
  ...CUSTOMER_INVOICE,
  status: { in: [...OPEN_INVOICE_STATUSES, 'PAID'] },
} satisfies Prisma.InvoiceWhereInput;

export const isShownInvoice = (inv: { type: string; status: string }) =>
  inv.type === SHOWN_INVOICE.type && (SHOWN_INVOICE.status.in as string[]).includes(inv.status);

/** Bookings whose invoice can only be this traveler's. An unknown number of people counts as more than one. */
export const soleTravelerBookings = (tenantId: string, pilgrimId: string): Prisma.BookingWhereInput => ({
  tenantId,
  travelerCount: 1,
  subAgentId: null,
  pilgrims: { some: { pilgrimId, tenantId }, every: { pilgrimId } },
});

/** The same rule for one booking already read. */
export function soleTraveler(booking: {
  travelerCount: number | null;
  subAgentId: string | null;
  pilgrims: { pilgrimId: string }[];
}): string | null {
  return booking.travelerCount === 1 && !booking.subAgentId && booking.pilgrims.length === 1
    ? booking.pilgrims[0].pilgrimId
    : null;
}
