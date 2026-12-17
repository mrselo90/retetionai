import type { Metadata } from 'next';

// The page is a client component and cannot export metadata itself.
export const metadata: Metadata = {
  title: 'Data Processing Addendum — Recete',
  description:
    'The terms under which Recete processes customer personal data on behalf of merchants.',
  alternates: { canonical: '/data-processing-addendum' },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
