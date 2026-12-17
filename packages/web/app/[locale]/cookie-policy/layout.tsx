import type { Metadata } from 'next';

// The page is a client component and cannot export metadata itself.
export const metadata: Metadata = {
  title: 'Cookie Policy — Recete',
  description: 'The cookies Recete uses and how to manage your consent.',
  alternates: { canonical: '/cookie-policy' },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
