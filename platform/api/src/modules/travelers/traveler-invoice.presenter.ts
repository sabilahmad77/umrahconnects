import { isOverdueInvoice } from '../finance/invoice-totals';

/**
 * What a traveler may see of an invoice issued to them (D-022). Every field is copied
 * explicitly: no notes, billing address, staff, payment references, internal ids of the
 * booking or traveler, or a column added later.
 */

export interface TravelerInvoiceSource {
  id: string;
  invoiceRef: string;
  status: string;
  currency: string;
  issuedToName: string | null;
  issuedAt: Date | null;
  dueAt: Date | null;
  paidAt: Date | null;
  subtotalCents: bigint;
  taxCents: bigint;
  discountCents: bigint;
  totalCents: bigint;
  paidCents: bigint;
}

export interface TravelerInvoiceSummary {
  id: string;
  invoiceRef: string;
  status: string;
  isOverdue: boolean;
  currency: string;
  issuedAt: Date | null;
  dueAt: Date | null;
  totalCents: number;
  paidCents: number;
  dueCents: number;
  organization: { name: string };
  traveler: { name: string };
}

export function presentInvoiceSummary(
  inv: TravelerInvoiceSource,
  organizationName: string,
  travelerName: string,
): TravelerInvoiceSummary {
  const totalCents = Number(inv.totalCents);
  const paidCents = Number(inv.paidCents);
  return {
    id: inv.id,
    invoiceRef: inv.invoiceRef,
    status: inv.status,
    isOverdue: isOverdueInvoice(inv),
    currency: inv.currency,
    issuedAt: inv.issuedAt,
    dueAt: inv.dueAt,
    totalCents,
    paidCents,
    dueCents: Math.max(0, totalCents - paidCents),
    organization: { name: organizationName },
    traveler: { name: travelerName },
  };
}

export interface TravelerInvoiceLine {
  description: string;
  quantity: number | null;
  unitPriceCents: number | null;
  totalCents: number | null;
}

/** Lines were saved in cents or in whole currency units, depending on where the invoice was made. */
export function presentLines(items: unknown): TravelerInvoiceLine[] {
  if (!Array.isArray(items)) return [];
  const number = (v: unknown): number | null => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const cents = (inCents: unknown, major: unknown): number | null => {
    const whole = number(major);
    return number(inCents) ?? (whole === null ? null : Math.round(whole * 100));
  };
  return items
    .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
    .map((item) => {
      const quantity = number(item.qty ?? item.quantity);
      const unitPriceCents = cents(item.unitPriceCents, item.unitPrice);
      return {
        description: typeof item.description === 'string' ? item.description : 'Item',
        quantity,
        unitPriceCents,
        totalCents:
          cents(item.totalCents, item.total) ??
          (unitPriceCents === null ? null : Math.round(unitPriceCents * (quantity ?? 1))),
      };
    });
}

export interface InvoiceIssuer {
  name: string;
  nameAr: string | null;
  licenseNumber: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
}

export function presentInvoice(
  inv: TravelerInvoiceSource & { lineItems: unknown },
  issuer: InvoiceIssuer,
  travelerName: string,
  bookingRef: string | null,
) {
  return {
    ...presentInvoiceSummary(inv, issuer.name, travelerName),
    issuedToName: inv.issuedToName,
    paidAt: inv.paidAt,
    subtotalCents: Number(inv.subtotalCents),
    taxCents: Number(inv.taxCents),
    discountCents: Number(inv.discountCents),
    lineItems: presentLines(inv.lineItems),
    bookingRef,
    // As printed on the invoice: whom to ask about it.
    issuer: {
      name: issuer.name,
      nameAr: issuer.nameAr,
      licenseNumber: issuer.licenseNumber,
      email: issuer.email,
      phone: issuer.phone,
      website: issuer.website,
    },
  };
}
export type TravelerInvoiceView = ReturnType<typeof presentInvoice>;
