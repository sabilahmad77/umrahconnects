/** Amounts in different currencies are never added together: totals are kept per currency. */

/** Codes stored before they were normalised may be in lower case: `sar` is `SAR`. */
export const currencyCode = (currency: string | null | undefined): string => (currency ?? 'SAR').trim().toUpperCase();

/** SAR first, then alphabetical: the first one is the currency a screen leads with. */
export const byCurrencyOrder = (a: string, b: string): number =>
  Number(b === 'SAR') - Number(a === 'SAR') || a.localeCompare(b);

/** A sum and a count per currency, leading currency first. */
export function totalsByCurrency(rows: { currency: string; cents: bigint | null | undefined; count: number }[]) {
  const totals = new Map<string, { cents: bigint; count: number }>();
  for (const row of rows) {
    const code = currencyCode(row.currency);
    const total = totals.get(code) ?? { cents: 0n, count: 0 };
    totals.set(code, { cents: total.cents + BigInt(row.cents ?? 0), count: total.count + row.count });
  }
  return [...totals]
    .sort(([a], [b]) => byCurrencyOrder(a, b))
    .map(([currency, t]) => ({ currency, amountCents: Number(t.cents), count: t.count }));
}

/** The leading currency's total, and the rest beside it. */
export function leadingTotal(rows: Parameters<typeof totalsByCurrency>[0]) {
  const [main = { currency: 'SAR', amountCents: 0, count: 0 }, ...others] = totalsByCurrency(rows);
  return { main, others };
}
