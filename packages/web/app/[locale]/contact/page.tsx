import type { Metadata } from 'next';
import { CompanyIdentityBlock } from '@/components/site/CompanyIdentityBlock';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { publicAlternates, publicPath } from '@/lib/publicPages';
import { LanguageSwitch } from '@/components/site/LanguageSwitch';

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations('Contact');
  return {
    title: t('metaTitle'),
    description: t('metaDescription'),
    alternates: publicAlternates('/contact', locale),
  };
}

export default function ContactPage() {
  const t = useTranslations('Contact');
  const locale = useLocale();

  return (
    <div className="min-h-screen bg-[#f6f4ea] px-4 py-12 sm:px-6">
      <div className="mx-auto max-w-5xl">
        <div className="rounded-[32px] border border-black/5 bg-white p-8 shadow-[0_18px_60px_rgba(10,61,46,.08)] sm:p-12">
          <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-[#0A3D2E]/70">
            {t('eyebrow')}
          </p>
          <h1 className="!mt-3 !text-4xl !font-semibold tracking-tight text-[#0A3D2E] sm:!text-5xl">
            {t('title')}
          </h1>
          <p className="!mt-5 max-w-3xl text-base leading-8 text-zinc-700">{t('intro')}</p>

          <div className="mt-10 grid gap-6 lg:grid-cols-[.95fr_1.05fr]">
            <section className="rounded-[28px] border border-black/5 bg-[#fcfbf5] p-6 sm:p-7">
              <h2 className="!text-2xl !font-semibold tracking-tight text-[#0A3D2E]">
                {t('channels')}
              </h2>
              <div className="mt-6 space-y-5 text-sm leading-7 text-zinc-700 sm:text-[15px]">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.2em] text-zinc-500">
                    {t('general')}
                  </p>
                  <a
                    href="mailto:recete@recete.co.uk"
                    className="mt-2 block font-medium text-[#0A3D2E] hover:underline"
                  >
                    recete@recete.co.uk
                  </a>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.2em] text-zinc-500">
                    {t('support')}
                  </p>
                  <a
                    href="mailto:support@recete.co.uk"
                    className="mt-2 block font-medium text-[#0A3D2E] hover:underline"
                  >
                    support@recete.co.uk
                  </a>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.2em] text-zinc-500">
                    {t('legal')}
                  </p>
                  <a
                    href="mailto:legal@recete.co.uk"
                    className="mt-2 block font-medium text-[#0A3D2E] hover:underline"
                  >
                    legal@recete.co.uk
                  </a>
                  <a
                    href="mailto:privacy@recete.co.uk"
                    className="mt-1 block font-medium text-[#0A3D2E] hover:underline"
                  >
                    privacy@recete.co.uk
                  </a>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.2em] text-zinc-500">
                    {t('phone')}
                  </p>
                  <a
                    href="tel:+447915922506"
                    className="mt-2 block font-medium text-[#0A3D2E] hover:underline"
                  >
                    +44 7915 922506
                  </a>
                </div>
              </div>
            </section>

            <CompanyIdentityBlock compact showLinks={false} />
          </div>

          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href="/privacy"
              className="rounded-full border border-[#0A3D2E]/15 px-5 py-3 text-sm font-semibold text-[#0A3D2E]"
            >
              {t('privacyLink')}
            </Link>
            <Link
              href="/terms"
              className="rounded-full border border-[#0A3D2E]/15 px-5 py-3 text-sm font-semibold text-[#0A3D2E]"
            >
              {t('termsLink')}
            </Link>
            <Link
              href={publicPath('/', locale)}
              className="rounded-full bg-[#0A3D2E] px-5 py-3 text-sm font-semibold text-[#f8f5e6]"
            >
              {t('home')}
            </Link>
            <LanguageSwitch
              path="/contact"
              locale={locale}
              className="rounded-full px-5 py-3 text-sm font-semibold text-[#0A3D2E] underline underline-offset-4"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
