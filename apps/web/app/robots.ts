import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/site';

/**
 * Signed-in and one-person pages carry "noindex" instead of a rule here: a
 * crawler has to be able to open a page to see that it must not list it.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: '/proxy-api/' },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
