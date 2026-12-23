import { Prisma } from '@prisma/client';
import { CUSTOMER_INVOICE, OPEN_INVOICE_STATUSES } from '../finance/invoice-totals';

/**
 * Which invoices belong to a traveler (D-022): the ones that name them (`pilgrimId`), and no
 * others. Reading never looks at the booking, because its travelers can change after the
 * invoice was issued and the invoice must not change hands with them.
 *
 * The name is set once, when an invoice is made for a booking (or a draft is first tied to one),
 * if the booking can only mean one person (`soleTraveler`). A booking for more people, or sold
 * through a sub-agent, has no obvious payer, and it does not record who leads it, so its invoice
 * names nobody until the organization chooses. Nobody, once chosen, stays nobody.
 */

/** Issued to a customer. A draft, and a cancelled or void invoice (which may never have been issued), stays inside. */
export const SHOWN_INVOICE = {
  ...CUSTOMER_INVOICE,
  status: { in: [...OPEN_INVOICE_STATUSES, 'PAID'] },
} satisfies Prisma.InvoiceWhereInput;

export const isShownInvoice = (inv: { type: string; status: string }) =>
  inv.type === SHOWN_INVOICE.type && (SHOWN_INVOICE.status.in as string[]).includes(inv.status);

/** What `soleTraveler` needs to know of a booking. */
export const SOLE_TRAVELER_FIELDS = {
  travelerCount: true,
  subAgentId: true,
  pilgrims: { select: { pilgrimId: true }, orderBy: [{ addedAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.BookingSelect;

/** The only person a booking is for, if there is one. An unknown number of people counts as more than one. */
export function soleTraveler(booking: {
  travelerCount: number | null;
  subAgentId: string | null;
  pilgrims: { pilgrimId: string }[];
}): string | null {
  return booking.travelerCount === 1 && !booking.subAgentId && booking.pilgrims.length === 1
    ? booking.pilgrims[0].pilgrimId
    : null;
}
