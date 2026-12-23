import type { Metadata } from 'next';
import { PublicListing } from '@/components/marketplace/public-listing';
import { publishedListing } from '@/lib/published-listings';
import { PRIVATE_PAGE, pageMetadata } from '@/lib/site';

/** A shared listing link shows the listing's own name, summary and photo. */
export async function generateMetadata({ params }: { params: { id: string } }): Promise<Metadata> {
  const listing = await publishedListing(params.id);
  if (!listing) return { title: 'Listing', ...PRIVATE_PAGE };
  const seller = listing.vendor?.name ? ` by ${listing.vendor.name}` : '';
  const summary = (listing.description ?? '').replace(/\s+/g, ' ').trim();
  const page = pageMetadata({
    title: listing.name,
    description: summary.length > 160 ? `${summary.slice(0, 157)}…` : summary || `${listing.name}${seller} on Umrah Connect.`,
    path: `/marketplace-preview/${params.id}`,
  });
  const photo = listing.imageUrls?.[0];
  return photo
    ? { ...page, openGraph: { ...page.openGraph, images: [photo] }, twitter: { ...page.twitter, images: [photo] } }
    : page;
}

export default function MarketplacePreviewListingPage({ params }: { params: { id: string } }) {
  return <PublicListing id={params.id} />;
}
