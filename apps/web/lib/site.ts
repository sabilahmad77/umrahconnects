import type { Metadata } from 'next';

/** The public address of the site, used in canonical links, the sitemap and link previews. */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? 'https://umrahconnect.io').replace(/\/+$/, '');

export const SITE_DESCRIPTION =
  'Umrah Connect brings travelers, operators, hotels, transport companies and visa agencies together: find services, manage bookings and keep every trip in one place.';

/** The picture shown when a page is shared. Listings show their own photo instead. */
const SHARE_IMAGE = { url: '/share-card.png', width: 1200, height: 630, alt: 'Umrah Connect: one platform for every Umrah journey' };

/** Title, description, canonical address and link preview of a public page. The layout adds "| Umrah Connect" to the title. */
export function pageMetadata({ title, description, path }: { title: string; description: string; path: string }): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: { title, description, url: path, images: [SHARE_IMAGE], siteName: 'Umrah Connect', type: 'website', locale: 'en_US' },
    twitter: { card: 'summary_large_image', title, description, images: [SHARE_IMAGE] },
  };
}

/** For pages that only make sense to one person: sign-in links, tokens and the workspace. */
export const PRIVATE_PAGE: Metadata = { robots: { index: false, follow: false } };

/** Public pages that search engines may list. Articles and published listings are added by the sitemap. */
export const PUBLIC_PAGES = [
  '/', '/solutions', '/workflow', '/marketplace-preview', '/social-preview', '/pricing', '/about', '/integrations',
  '/security', '/resources', '/help', '/careers', '/partners', '/contact', '/signup', '/privacy', '/terms', '/account/delete',
] as const;
