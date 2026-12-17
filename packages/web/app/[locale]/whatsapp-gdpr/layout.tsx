import type { Metadata } from 'next';

// The page is a client component and cannot export metadata itself.
export const metadata: Metadata = {
  title: 'WhatsApp & GDPR — Recete',
  description:
    'Guidance for merchants on consent and data protection when messaging customers on WhatsApp.',
  alternates: { canonical: '/whatsapp-gdpr' },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
