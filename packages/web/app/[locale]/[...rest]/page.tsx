import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

export const metadata: Metadata = { title: 'Page not found — Recete' };

/** Unknown addresses end here, so they get the localized not-found page. */
export default function UnknownPage() {
  notFound();
}
