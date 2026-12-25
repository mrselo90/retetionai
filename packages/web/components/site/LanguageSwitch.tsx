'use client';

import { publicPath } from '@/lib/publicPages';

/**
 * Opens a public page in the other language and remembers the choice, which
 * also sets the language of the sign-in pages and the dashboard. A plain link:
 * the cookie has to go out with the request.
 */
export function LanguageSwitch({
  path,
  locale,
  className,
}: {
  path: string;
  locale: string;
  className?: string;
}) {
  const other = locale === 'tr' ? 'en' : 'tr';
  return (
    <a
      href={publicPath(path, other)}
      hrefLang={other}
      lang={other}
      className={className}
      onClick={() => {
        document.cookie = `NEXT_LOCALE=${other}; path=/; max-age=31536000; samesite=lax`;
      }}
    >
      {other === 'tr' ? 'Türkçe' : 'English'}
    </a>
  );
}
