/**
 * Passes through: <html> is rendered by [locale]/layout.tsx, where the language
 * is known, and by not-found.tsx for addresses that never reach a locale.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return children;
}
