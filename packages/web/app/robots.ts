import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/siteUrl';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      // Signed-in areas: nothing to index, and crawling them only produces
      // login redirects. Locale-prefixed forms (/en/dashboard) included.
      disallow: ['/dashboard', '/admin', '/*/dashboard', '/*/admin'],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
