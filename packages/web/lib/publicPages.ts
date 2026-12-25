import type { Metadata } from 'next';

/**
 * The public site's addresses. English pages live at the plain address, their
 * Turkish versions under /tr. The legal pages exist in English only.
 * proxy.ts serves these; everything else (sign-in, dashboard) keeps one
 * address and takes its language from the visitor's cookie or browser.
 */
export const TRANSLATED_PATHS = ['/', '/about', '/contact', '/help'];
export const ENGLISH_ONLY_PATHS = [
  '/privacy',
  '/terms',
  '/security',
  '/cookie-policy',
  '/data-processing-addendum',
  '/whatsapp-gdpr',
];

/** The address of a public page in a language. Pages without a translation keep theirs. */
export function publicPath(path: string, locale: string): string {
  if (locale !== 'tr' || !TRANSLATED_PATHS.includes(path)) return path;
  return path === '/' ? '/tr' : `/tr${path}`;
}

/** Canonical address and language versions of a translated page. */
export function publicAlternates(path: string, locale: string): Metadata['alternates'] {
  return {
    canonical: publicPath(path, locale),
    languages: { en: path, tr: publicPath(path, 'tr'), 'x-default': path },
  };
}
