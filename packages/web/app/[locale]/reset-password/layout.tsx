import type { Metadata } from 'next';

// The page is a client component and cannot export metadata itself.
export const metadata: Metadata = { title: 'Set a new password — Recete' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
