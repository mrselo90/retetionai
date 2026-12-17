import type { Metadata } from 'next';

// The page is a client component and cannot export metadata itself.
export const metadata: Metadata = {
  title: 'Security Overview — Recete',
  description: 'The security controls Recete uses to protect merchant and customer data.',
  alternates: { canonical: '/security' },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
