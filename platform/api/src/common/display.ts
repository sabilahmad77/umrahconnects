/** "SAR 1,250.50": the amount as it is written in notifications. Amounts are stored in hundredths. */
export function formatMoney(currency: string, cents: number | bigint): string {
  return `${currency} ${(Number(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "PARTIALLY_PAID" → "partially paid". */
export function statusWords(status: string): string {
  return status.toLowerCase().replace(/_/g, ' ');
}
