import { formatAmount } from './money';

/** The leading currency has the large figures; every other one is named beside them, never added in. */
export function OtherCurrencies({ currency, others }: { currency?: string; others?: any[] }) {
  if (!others?.length) return null;
  const line = (c: any) =>
    [
      `${formatAmount(c.collectedCents, c.currency)} collected`,
      `${formatAmount(c.outstandingCents, c.currency)} outstanding`,
      c.draftCents > 0 && `${formatAmount(c.draftCents, c.currency)} in drafts`,
      c.commissionCents > 0 && `${formatAmount(c.commissionCents, c.currency)} commission`,
      c.marketplaceCents > 0 && `${formatAmount(c.marketplaceCents, c.currency)} marketplace card payments`,
    ]
      .filter(Boolean)
      .join(', ');
  return (
    <p className="text-xs text-gray-600">
      Figures are in {currency ?? 'SAR'}. Other currencies: {others.map(line).join('; ')}.
    </p>
  );
}

/** The same for the booked value on the hotel, transport and visa dashboards. */
export function OtherBookedValue({ others }: { others?: { currency: string; amountCents: number; count: number }[] }) {
  if (!others?.length) return null;
  return (
    <p className="text-xs text-gray-600">
      Also booked: {others.map((c) => `${formatAmount(c.amountCents, c.currency)} (${c.count})`).join(', ')}
    </p>
  );
}
