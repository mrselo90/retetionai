import type { Metadata } from 'next';
import { useLocale, useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { publicAlternates, publicPath } from '@/lib/publicPages';
import { LanguageSwitch } from '@/components/site/LanguageSwitch';

/**
 * Public setup guide and FAQ, linked from the Shopify App Store listing.
 *
 * The texts (messages/*.json, "Help") state how the product behaves. Keep them
 * in step with the code: send times (shared/sendWindow.ts), check-ins
 * (api/lib/messageScheduler.ts), languages (api/lib/i18n.ts), plans
 * (shopify-app/app/lib/planTiers.ts).
 *
 * .legal-page and the "!" utilities are needed because app/base.css resets
 * heading and paragraph styles outside any layer.
 */
type Step = { title: string; body: string };
type Group = { title: string; items: Array<{ q: string; a: string }> };

const SUPPORT_EMAIL = 'support@recete.co.uk';
const OUTLINE_LINK =
  'rounded-full border border-[#0A3D2E]/15 px-5 py-3 text-sm font-semibold text-[#0A3D2E]';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations('Help');
  return {
    title: t('metaTitle'),
    description: t('metaDescription'),
    alternates: publicAlternates('/help', locale),
  };
}

export default function HelpPage() {
  const t = useTranslations('Help');
  const locale = useLocale();
  const steps = t.raw('steps') as Step[];
  const groups = t.raw('groups') as Group[];

  return (
    <main className="legal-page min-h-screen bg-[#f6f4ea] px-4 py-12 sm:px-6">
      <div className="mx-auto max-w-4xl rounded-[32px] border border-black/5 bg-white p-6 shadow-[0_18px_60px_rgba(10,61,46,.08)] sm:p-12">
        <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-[#0A3D2E]/70">
          {t('eyebrow')}
        </p>
        <h1 className="!mt-3 !text-3xl tracking-tight text-[#0A3D2E] sm:!text-4xl">{t('title')}</h1>
        <p className="!mt-5 max-w-3xl text-base leading-8 text-zinc-700">{t('intro')}</p>
        <nav className="mt-6 flex flex-wrap gap-3">
          <a href="#setup" className={OUTLINE_LINK}>
            {t('jumpSetup')}
          </a>
          <a href="#faq" className={OUTLINE_LINK}>
            {t('jumpFaq')}
          </a>
        </nav>

        <section id="setup" className="mt-12 scroll-mt-6">
          <h2 className="text-2xl font-semibold tracking-tight text-[#0A3D2E]">
            {t('setupTitle')}
          </h2>
          <p className="!mt-2 text-[15px] leading-7 text-zinc-700">{t('setupIntro')}</p>
          <ol className="mt-6 space-y-6">
            {steps.map((step, index) => (
              <li key={step.title} className="flex gap-4">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#0A3D2E] text-sm font-semibold text-[#f8f5e6]"
                >
                  {index + 1}
                </span>
                <div>
                  <h3 className="!pt-1 text-base font-semibold text-[#0A3D2E]">{step.title}</h3>
                  <p className="!mt-1 text-[15px] leading-7 text-zinc-700">{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section id="faq" className="mt-14 scroll-mt-6">
          <h2 className="text-2xl font-semibold tracking-tight text-[#0A3D2E]">{t('faqTitle')}</h2>
          {groups.map((group) => (
            <div key={group.title} className="mt-8">
              <h3 className="text-base font-semibold text-zinc-500">{group.title}</h3>
              <div className="mt-2 divide-y divide-black/10 border-y border-black/10">
                {group.items.map((item) => (
                  <details key={item.q} className="group">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-base font-medium text-[#0A3D2E] [&::-webkit-details-marker]:hidden">
                      {item.q}
                      <span
                        aria-hidden="true"
                        className="text-xl leading-none group-open:rotate-45"
                      >
                        +
                      </span>
                    </summary>
                    <p className="!pb-5 !pr-8 text-[15px] leading-7 text-zinc-700">{item.a}</p>
                  </details>
                ))}
              </div>
            </div>
          ))}
        </section>

        <section className="mt-14 rounded-[28px] border border-black/5 bg-[#fcfbf5] p-6 sm:p-7">
          <h2 className="text-2xl font-semibold tracking-tight text-[#0A3D2E]">{t('moreTitle')}</h2>
          <p className="!mt-2 text-[15px] leading-7 text-zinc-700">
            {t('moreBody')} {SUPPORT_EMAIL}
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <a
              href={`mailto:${SUPPORT_EMAIL}`}
              className="rounded-full bg-[#0A3D2E] px-5 py-3 text-sm font-semibold text-[#f8f5e6]"
            >
              {t('emailUs')}
            </a>
            <Link href="/whatsapp-gdpr" className={OUTLINE_LINK}>
              {t('gdprLink')}
            </Link>
            <Link href="/privacy" className={OUTLINE_LINK}>
              {t('privacyLink')}
            </Link>
            <Link href={publicPath('/', locale)} className={OUTLINE_LINK}>
              {t('homeLink')}
            </Link>
            <LanguageSwitch path="/help" locale={locale} className={OUTLINE_LINK} />
          </div>
        </section>
      </div>
    </main>
  );
}
