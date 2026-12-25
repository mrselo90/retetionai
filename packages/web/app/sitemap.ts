import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/siteUrl';
import { ENGLISH_ONLY_PATHS, TRANSLATED_PATHS, publicPath } from '@/lib/publicPages';

const absolute = (path: string) => `${SITE_URL}${path}`;

const entry = (path: string, home: boolean) => ({
  url: absolute(path),
  changeFrequency: home ? ('weekly' as const) : ('monthly' as const),
  priority: home ? 1 : 0.5,
});

// Public pages only.
export default function sitemap(): MetadataRoute.Sitemap {
  const translated = TRANSLATED_PATHS.flatMap((path) => {
    const languages = { en: absolute(path), tr: absolute(publicPath(path, 'tr')) };
    return ['en', 'tr'].map((locale) => ({
      ...entry(publicPath(path, locale), path === '/'),
      alternates: { languages },
    }));
  });
  return [...translated, ...ENGLISH_ONLY_PATHS.map((path) => entry(path, false))];
}
