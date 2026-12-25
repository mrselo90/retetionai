import type { Metadata } from 'next';
import { HtmlShell } from '@/components/site/HtmlShell';
import { NotFoundMessage } from '@/components/site/NotFoundMessage';
import en from '@/messages/en.json';

export const metadata: Metadata = { title: 'Page not found — Recete' };

/** Addresses the locale routing skips, such as /old-page.html. */
export default function RootNotFound() {
  return (
    <HtmlShell lang="en">
      <NotFoundMessage {...en.NotFound} />
    </HtmlShell>
  );
}
