import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/siteUrl';

// Public pages only. URLs carry no locale prefix (localePrefix: 'never').
const PUBLIC_PATHS = [
  '',
  '/about',
  '/contact',
  '/help',
  '/privacy',
  '/terms',
  '/security',
  '/cookie-policy',
  '/data-processing-addendum',
  '/whatsapp-gdpr',
];

export default function sitemap(): MetadataRoute.Sitemap {
  return PUBLIC_PATHS.map((path) => ({
    url: `${SITE_URL}${path || '/'}`,
    changeFrequency: path === '' ? 'weekly' : 'monthly',
    priority: path === '' ? 1 : 0.5,
  }));
}
