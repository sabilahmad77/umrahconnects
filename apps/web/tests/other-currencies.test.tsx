import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OtherBookedValue, OtherCurrencies } from '@/components/finance/other-currencies';

const none = { collectedCents: 0, outstandingCents: 0, draftCents: 0 };

describe('money in other currencies', () => {
  it('is named beside the leading currency, leaving out what is zero', () => {
    const html = renderToStaticMarkup(
      <OtherCurrencies currency="SAR" others={[
        { ...none, currency: 'EUR', draftCents: 3333, marketplaceCents: 12000 },
        { ...none, currency: 'USD', collectedCents: 83000, outstandingCents: 18000, commissionCents: 4000 },
        { ...none, currency: 'GBP' },
      ]} />,
    );
    expect(html).toContain(
      'Figures are in SAR. Other currencies: EUR 33.33 in drafts, EUR 120.00 marketplace card payments; USD 830.00 collected, USD 180.00 outstanding, USD 40.00 commission.',
    );
  });
  it('shows nothing when there is only one currency', () => {
    expect(renderToStaticMarkup(<OtherCurrencies currency="USD" others={[]} />)).toBe('');
    expect(renderToStaticMarkup(<OtherCurrencies others={[{ ...none, currency: 'GBP' }]} />)).toBe('');
    expect(renderToStaticMarkup(<OtherBookedValue />)).toBe('');
  });
  it('lists other booked values with their number of bookings', () => {
    expect(renderToStaticMarkup(<OtherBookedValue others={[{ currency: 'USD', amountCents: 20000, count: 1 }]} />)).toContain('USD 200.00 (1)');
  });
});
