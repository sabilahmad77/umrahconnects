import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InvoiceRow } from '../components/travelers/my-invoices';
import { MyInvoiceView } from '../components/travelers/my-invoice-detail';
import { travelerInvoiceStatus } from '../components/travelers/link-presentation';
import { InvoiceDocument } from '../components/finance/invoice-document';
import { travelerNote } from '../components/finance/invoice-traveler-card';
import type { TravelerInvoice } from '../hooks/use-traveler-invoices';

const inv: TravelerInvoice = {
  id: 'i1', invoiceRef: 'INV-2026-00001', status: 'PARTIALLY_PAID', isOverdue: false, currency: 'SAR',
  issuedAt: '2026-10-01T00:00:00Z', dueAt: '2026-10-15T00:00:00Z', paidAt: null, totalCents: 110000, paidCents: 40000, dueCents: 70000,
  subtotalCents: 100000, taxCents: 15000, discountCents: 5000, issuedToName: 'Amina Rahman', bookingRef: 'BK-1',
  lineItems: [{ description: 'Umrah package', quantity: 1, unitPriceCents: 100000, totalCents: 100000 }],
  organization: { name: 'Al-Noor' }, traveler: { name: 'Amina Rahman' },
  issuer: { name: 'Al-Noor', nameAr: null, licenseNumber: null, email: 'office@alnoor.test', phone: '+966 50 000 0000', website: null },
};

describe('invoices on a traveler’s travel plan', () => {
  it('shows total, paid and what is still due, and opens the traveler’s own page', () => {
    const html = renderToStaticMarkup(<InvoiceRow inv={inv} />);
    expect(html).toContain('href="/travel-plan/invoices/i1"');
    expect(html).toMatch(/1,100\.00/);
    expect(html).toMatch(/400\.00/);
    expect(html).toMatch(/700\.00.*due by 15 Oct 2026/);
    expect(renderToStaticMarkup(<InvoiceRow inv={{ ...inv, dueCents: 0, status: 'PAID' }} />)).toContain('Nothing due');
  });

  it('the page shows the invoice and whom to pay, and offers no payment or edit', () => {
    const html = renderToStaticMarkup(<MyInvoiceView inv={inv} />);
    for (const text of ['INV-2026-00001', 'Umrah package', 'Still due', 'BK-1', 'tel:+966500000000', 'mailto:office@alnoor.test', 'directly']) expect(html, text).toContain(text);
    expect(html).not.toMatch(/<button|<form|<input/);
  });

  it('prints from the same fields, without a notes section', () => {
    const html = renderToStaticMarkup(<InvoiceDocument inv={inv} />);
    expect(html).toContain('Amount due');
    expect(html).not.toContain('Notes');
  });

  it('names the state in the traveler’s words', () => {
    expect(['ISSUED', 'SENT', 'PARTIALLY_PAID', 'PAID'].map((status) => travelerInvoiceStatus({ status, isOverdue: false }).label)).toEqual(['To pay', 'To pay', 'Partly paid', 'Paid']);
    expect(travelerInvoiceStatus({ status: 'ISSUED', isOverdue: true }).label).toBe('Overdue');
  });
});

describe('who sees an invoice, as staff read it', () => {
  const [a, b] = [{ id: 'a', name: 'Amina' }, { id: 'b', name: 'Bilal' }];
  it('says why nobody sees it, or who does', () => {
    expect(travelerNote({ traveler: null, chosen: false, linked: false, visible: false, choices: [a, b] }, 'ISSUED')).toMatch(/choose who it is for/);
    const one = { traveler: a, chosen: true, linked: true, visible: true, choices: [a, b] };
    expect(travelerNote(one, 'ISSUED')).toBe('Amina sees it in their own account.');
    expect(travelerNote({ ...one, visible: false }, 'DRAFT')).toMatch(/once it is issued/);
    expect(travelerNote({ ...one, visible: false }, 'VOID')).toMatch(/because it is void/);
    expect(travelerNote({ ...one, linked: false, visible: false }, 'ISSUED')).toMatch(/has not linked an account/);
  });
});
