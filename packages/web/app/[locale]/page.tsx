import type { Metadata } from 'next';
import { LandingPage } from '@/components/landing-page/LandingPage';
import { LANDING_COPY } from '@/components/landing-page/copy';
import { publicAlternates, publicPath } from '@/lib/publicPages';

type Props = { params: Promise<{ locale: string }> };

const TR_TITLE = "Recete — Shopify mağazaları için WhatsApp'ta satış sonrası yapay zekâ";
const TR_DESCRIPTION =
  "Recete, teslimattan sonra müşterinize WhatsApp'tan kullanım rehberi gönderir ve sorularını yanıtlar. Daha az iade, daha çok tekrar alışveriş.";

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const alternates = publicAlternates('/', locale);
  // The English texts are the layout's defaults.
  if (locale !== 'tr') return { alternates };
  return {
    title: TR_TITLE,
    description: TR_DESCRIPTION,
    alternates,
    openGraph: {
      title: TR_TITLE,
      description: TR_DESCRIPTION,
      type: 'website',
      locale: 'tr_TR',
      url: publicPath('/', locale),
    },
    twitter: { card: 'summary_large_image', title: TR_TITLE, description: TR_DESCRIPTION },
  };
}

export default async function Home({ params }: Props) {
  const { locale } = await params;
  return <LandingPage copy={LANDING_COPY[locale] ?? LANDING_COPY.en} locale={locale} />;
}
