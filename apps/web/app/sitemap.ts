import type { MetadataRoute } from 'next';
import { ARTICLES } from '@/lib/articles';
import { publishedListings } from '@/lib/published-listings';
import { PUBLIC_PAGES, SITE_URL } from '@/lib/site';

/** Rebuilt on request so new listings appear without a deploy; the listing reads are cached for ten minutes. */
export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const listings = await publishedListings();
  return [
    ...PUBLIC_PAGES.map((path) => ({ url: `${SITE_URL}${path === '/' ? '' : path}` })),
    ...ARTICLES.map((article) => ({ url: `${SITE_URL}/resources/${article.slug}` })),
    ...listings.map((listing) => ({
      url: `${SITE_URL}/marketplace-preview/${listing.id}`,
      ...(listing.updatedAt ? { lastModified: listing.updatedAt } : {}),
    })),
  ];
}
