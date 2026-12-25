import '../../app/globals.css';
import '../../app/design-tokens.css';
import '../../app/recete-ui.css';
// Last, as Polaris React's stylesheet was: the base styles it used to provide.
import '../../app/base.css';
import { Geist, Geist_Mono, IBM_Plex_Sans, Instrument_Serif } from 'next/font/google';

const geistSans = Geist({
  subsets: ['latin'],
  variable: '--font-sans',
});

const geistMono = Geist_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
});

const instrumentSerif = Instrument_Serif({
  subsets: ['latin'],
  style: ['normal', 'italic'],
  variable: '--font-serif',
  weight: '400',
});

// The dashboard's typeface (design direction 1b). Loaded through next/font rather
// than the prototype's <link> to Google Fonts so it is self-hosted — no extra
// connection on first paint and no swap-in layout shift.
const ibmPlexSans = IBM_Plex_Sans({
  subsets: ['latin', 'latin-ext'], // latin-ext carries the Turkish ş/ğ/İ/ı glyphs
  weight: ['400', '500', '600', '700'],
  variable: '--font-plex',
  display: 'swap',
});

/**
 * <html> and <body> with the site's fonts and styles. Rendered by the locale
 * layout, which knows the language, and by the 404 for addresses outside it.
 */
export function HtmlShell({ lang, children }: { lang: string; children: React.ReactNode }) {
  return (
    <html
      lang={lang}
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} ${instrumentSerif.variable} ${ibmPlexSans.variable}`}
    >
      <body
        className="antialiased min-h-screen overflow-x-hidden"
        style={{
          paddingTop: 0,
          fontFamily:
            '"Avenir Next", "Segoe UI", "Helvetica Neue", Helvetica, Arial, sans-serif',
        }}
      >
        {children}
      </body>
    </html>
  );
}
