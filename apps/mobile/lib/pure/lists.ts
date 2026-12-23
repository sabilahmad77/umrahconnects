/**
 * Count labels and the query parameters list screens send when searching.
 * The server does the searching and paging, so a match past the first page is still found.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */

/** "1 booking", "2 bookings", "— bookings" when the count is unknown. */
export function countLabel(count: unknown, singular: string, plural = `${singular}s`): string {
  if (typeof count !== 'number' || !Number.isFinite(count)) return `— ${plural}`;
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

/** The shortest `search` limit among the list endpoints (marketplace and feed); a longer value is a 400. */
export const SEARCH_MAX = 100;

/** The trimmed search text, or `undefined` so a blank box sends no `search` parameter. */
export function searchParam(text: string | null | undefined): string | undefined {
  const t = (text ?? '').trim().slice(0, SEARCH_MAX).trim();
  return t ? t : undefined;
}

/**
 * Rows of every loaded page, each id once. A row added on the server between two page loads
 * shifts the rest down, so the next page repeats one that is already on screen.
 */
export function uniqueById<T>(rows: readonly T[]): T[] {
  const seen = new Set<unknown>();
  return rows.filter((row) => {
    const id = (row as { id?: unknown } | null)?.id;
    if (id === undefined || id === null) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export type MarketCategory = 'all' | 'hotels' | 'transport' | 'visa' | 'packages';

/** The UI category of a listing `type` (hotel_room, transport_service, …). */
export function marketCategoryOf(type?: string | null): Exclude<MarketCategory, 'all'> {
  const v = (type ?? '').toLowerCase();
  if (v.includes('hotel') || v.includes('room')) return 'hotels';
  if (v.includes('transport') || v.includes('coach') || v.includes('vehicle')) return 'transport';
  if (v.includes('visa')) return 'visa';
  return 'packages'; // catering / guide / other / package
}

/** The API category for a UI tile. "Packages" spans several API categories, so it is filtered after loading. */
const API_CATEGORY: Partial<Record<MarketCategory, string>> = {
  hotels: 'hotel_room',
  transport: 'transport_service',
  visa: 'visa_service',
};

/** `GET /marketplace/listings` parameters for a search box and a category tile. */
export function marketListingParams(cat: MarketCategory, text: string | null | undefined): { search?: string; category?: string } {
  const params: { search?: string; category?: string } = {};
  const search = searchParam(text);
  if (search) params.search = search;
  const category = API_CATEGORY[cat];
  if (category) params.category = category;
  return params;
}

/** True when the category is not one the API filters, so loaded pages are filtered here. */
export function marketFiltersLocally(cat: MarketCategory): boolean {
  return cat !== 'all' && !API_CATEGORY[cat];
}
