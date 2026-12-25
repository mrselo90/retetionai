import createMiddleware from 'next-intl/middleware';
import { NextResponse, type NextRequest } from 'next/server';
import { routing } from './i18n/routing';
import { ENGLISH_ONLY_PATHS, TRANSLATED_PATHS, publicPath } from './lib/publicPages';

const intlMiddleware = createMiddleware(routing);

/** Serves app/[locale]/<path>. next-intl reads the language from this header. */
function serve(request: NextRequest, locale: string, path: string) {
  const headers = new Headers(request.headers);
  headers.set('X-NEXT-INTL-LOCALE', locale);
  const url = request.nextUrl.clone();
  url.pathname = path === '/' ? `/${locale}` : `/${locale}${path}`;
  return NextResponse.rewrite(url, { request: { headers } });
}

/** The visitor's language by cookie or browser, as next-intl works it out. */
function visitorLocale(response: NextResponse) {
  const target = response.headers.get('x-middleware-rewrite');
  return target && /^\/tr(\/|$)/.test(new URL(target).pathname) ? 'tr' : 'en';
}

export default function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname.replace(/\/+$/, '') || '/';

  const turkishPage = TRANSLATED_PATHS.find((page) => publicPath(page, 'tr') === path);
  if (turkishPage) return serve(request, 'tr', turkishPage);
  if (ENGLISH_ONLY_PATHS.includes(path)) return serve(request, 'en', path);

  const response = intlMiddleware(request);
  if (TRANSLATED_PATHS.includes(path) && visitorLocale(response) === 'tr') {
    const url = request.nextUrl.clone();
    url.pathname = publicPath(path, 'tr');
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  // rc-relay is the PostHog proxy (see next.config.mjs). Without excluding it,
  // the locale rewrite turns /rc-relay/i/v0/e/ into /en/rc-relay/i/v0/e/, which
  // matches no route — every event 404s instead of reaching PostHog. Static
  // assets under it happen to survive via the `.*\..*` extension escape, so the
  // library loads and only the ingestion silently fails.
  matcher: ['/((?!api|_next|api-backend|rc-relay|.*\\..*).*)'],
};
