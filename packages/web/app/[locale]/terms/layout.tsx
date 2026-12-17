import type { Metadata } from 'next';

// The page is a client component and cannot export metadata itself.
export const metadata: Metadata = {
  title: 'Terms of Service — Recete',
  description:
    'The terms that govern use of Recete, including merchant responsibilities for WhatsApp messaging.',
  alternates: { canonical: '/terms' },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
