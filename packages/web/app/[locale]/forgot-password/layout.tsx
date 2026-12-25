import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

// The page is a client component and cannot export metadata itself.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('PageTitles');
  return { title: t('forgotPassword') };
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
