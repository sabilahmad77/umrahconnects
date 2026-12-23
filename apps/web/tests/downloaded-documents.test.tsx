import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { csvText } from '@/components/dashboard/csv';
import { InvoiceDocument, formatAddress, invoiceDay, invoiceLines } from '@/components/finance/invoice-document';

const invoice = {
  invoiceRef: 'INV-2026-00012',
  type: 'CUSTOMER',
  status: 'SENT',
  currency: 'SAR',
  subtotalCents: 100000,
  taxCents: 15000,
  discountCents: 0,
  totalCents: 115000,
  paidCents: 15000,
  issuedAt: '2026-12-01',
  dueAt: '2026-12-15',
  issuedToName: 'أحمد العلي',
  lineItems: [{ description: 'باقة العمرة', qty: 2, unitPriceCents: 50000, totalCents: 100000 }],
  issuer: { name: 'Al Haramain Travel', nameAr: 'الحرمين للسفر', email: 'office@example.com' },
};

const text = (inv: any) => renderToStaticMarkup(<InvoiceDocument inv={inv} />).replace(/<[^>]+>/g, ' ');

describe('printable invoice', () => {
  it('names both parties, the items, what is paid and what is due', () => {
    const page = text(invoice);
    for (const part of ['INV-2026-00012', 'Al Haramain Travel', 'الحرمين للسفر', 'أحمد العلي', 'باقة العمرة',
      '1 December 2026', '15 December 2026', 'SAR 1,150.00', 'SAR 1,000.00', 'VentraM Software Development FZCO']) {
      expect(page).toContain(part);
    }
  });

  it('asks for nothing on a void invoice and says a draft is a draft', () => {
    const voided = text({ ...invoice, status: 'VOID', paidCents: 0 });
    expect(voided).toContain('Do not pay this invoice');
    expect(voided).toMatch(/Amount due\s+SAR 0\.00/);
    expect(text({ ...invoice, status: 'DRAFT' })).toContain('has not been issued yet');
  });

  it('reads line items saved in cents and in whole units', () => {
    expect(invoiceLines([{ description: 'Hotel', quantity: 3, unitPrice: 10.5 }])).toEqual([
      { description: 'Hotel', quantity: 3, unitCents: 1050, totalCents: 3150 },
    ]);
    expect(invoiceLines(null)).toEqual([]);
  });

  it('writes an address in the usual order, whatever order it was saved in', () => {
    expect(formatAddress({ city: 'Riyadh', line1: 'King Fahd Road', email: 'a@example.com', country: '' })).toBe('King Fahd Road, Riyadh');
  });

  it('shows a calendar day as saved', () => {
    expect(invoiceDay('2026-12-01T00:00:00.000Z')).toBe('1 December 2026');
    expect(invoiceDay(null)).toBe('—');
  });
});

describe('downloaded spreadsheets', () => {
  it('start with the UTF-8 mark and cannot run a formula', () => {
    const csv = csvText([['Name'], ['مريم'], ['=1+1']]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('"مريم"');
    expect(csv).toContain(`"'=1+1"`);
  });
});
