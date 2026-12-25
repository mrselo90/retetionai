import type { Metadata } from 'next';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { publicAlternates, publicPath } from '@/lib/publicPages';
import { LanguageSwitch } from '@/components/site/LanguageSwitch';
import { CompanyIdentityBlock } from '@/components/site/CompanyIdentityBlock';

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations('About');
  return {
    title: t('metaTitle'),
    description: t('metaDescription'),
    alternates: publicAlternates('/about', locale),
  };
}

export default function AboutPage() {
  const t = useTranslations('About');
  const locale = useLocale();

  return (
    <div className="min-h-screen bg-[#f6f4ea] px-4 py-12 sm:px-6">
      <div className="mx-auto max-w-5xl">
        <div className="rounded-[32px] border border-black/5 bg-white p-8 shadow-[0_18px_60px_rgba(10,61,46,.08)] sm:p-12">
          <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-[#0A3D2E]/70">
            {t('eyebrow')}
          </p>
          <h1 className="!mt-3 max-w-3xl !text-4xl !font-semibold tracking-tight text-[#0A3D2E] sm:!text-5xl">
            {t('title')}
          </h1>
          <p className="mt-5 max-w-3xl text-base leading-8 text-zinc-700">{t('intro')}</p>

          <div className="mt-10 grid gap-6 lg:grid-cols-[1.2fr_.8fr]">
            <section className="rounded-[28px] border border-black/5 bg-[#fcfbf5] p-6 sm:p-7">
              <h2 className="!text-2xl !font-semibold tracking-tight text-[#0A3D2E]">
                {t('whatTitle')}
              </h2>
              <div className="mt-5 space-y-5 text-sm leading-7 text-zinc-700 sm:text-[15px]">
                <p>{t('what1')}</p>
                <p>{t('what2')}</p>
                <p>{t.rich('what3', { strong: (chunks) => <strong>{chunks}</strong> })}</p>
              </div>
            </section>

            <section className="rounded-[28px] border border-[#0A3D2E]/10 bg-[#0A3D2E] p-6 text-[#f8f5e6] sm:p-7">
              <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-[#f8f5e6]/70">
                {t('complianceTitle')}
              </p>
              <ul className="mt-5 space-y-4 text-sm leading-7 text-[#f8f5e6]/90 sm:text-[15px]">
                <li>{t('compliance1')}</li>
                <li>{t('compliance2')}</li>
                <li>{t('compliance3')}</li>
              </ul>
            </section>
          </div>

          <div className="mt-10">
            <CompanyIdentityBlock />
          </div>

          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href={publicPath('/contact', locale)}
              className="rounded-full bg-[#0A3D2E] px-5 py-3 text-sm font-semibold text-[#f8f5e6]"
            >
              {t('contact')}
            </Link>
            <Link
              href={publicPath('/', locale)}
              className="rounded-full border border-[#0A3D2E]/15 px-5 py-3 text-sm font-semibold text-[#0A3D2E]"
            >
              {t('home')}
            </Link>
            <LanguageSwitch
              path="/about"
              locale={locale}
              className="rounded-full px-5 py-3 text-sm font-semibold text-[#0A3D2E] underline underline-offset-4"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
