/**
 * Published listings, read on the server for link previews and the sitemap.
 * Search details are never worth a failed page: any problem reads as "nothing".
 */
const API = `${process.env.API_PROXY_ORIGIN ?? 'http://localhost:4000'}/api/v1`;

export interface PublishedListing {
  id: string;
  name: string;
  description?: string | null;
  imageUrls?: string[];
  updatedAt?: string;
  vendor?: { name?: string } | null;
}

async function read<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${API}${path}`, { next: { revalidate: 600 }, signal: AbortSignal.timeout(4000) });
    return res.ok ? ((await res.json()).data as T) : null;
  } catch {
    return null;
  }
}

export const publishedListing = (id: string) =>
  /^[0-9a-f-]{36}$/i.test(id) ? read<PublishedListing>(`/marketplace/listings/${id}`) : Promise.resolve(null);

/** Up to `pages` × 100 listings, newest first. */
export async function publishedListings(pages = 10): Promise<PublishedListing[]> {
  const all: PublishedListing[] = [];
  for (let page = 1; page <= pages; page++) {
    const batch = await read<{ items?: PublishedListing[] }>(`/marketplace/listings?limit=100&page=${page}`);
    all.push(...(batch?.items ?? []));
    if ((batch?.items?.length ?? 0) < 100) break;
  }
  return all;
}
