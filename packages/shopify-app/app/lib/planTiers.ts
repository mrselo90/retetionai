/**
 * The plans as the Billing page shows them. Shared so the setup guide quotes
 * the same prices as Billing; the Shopify Managed Pricing plans are the source
 * of truth, these mirror them (services/planDefinitions.ts holds the limits).
 * Client-safe: planDefinitions imports server-only Shopify code.
 */
export const STARTER_MONTHLY_PLAN = 'starter-monthly';
export const GROWTH_MONTHLY_PLAN = 'growth-monthly';
export const PRO_MONTHLY_PLAN = 'pro-monthly';

// Yearly plans are only named in types here.
export type PlanKey =
  | typeof STARTER_MONTHLY_PLAN
  | 'starter-yearly'
  | typeof GROWTH_MONTHLY_PLAN
  | 'growth-yearly'
  | typeof PRO_MONTHLY_PLAN
  | 'pro-yearly';

export const PLAN_TIERS: ReadonlyArray<{
  tier: string;
  monthly: string;
  yearly: string;
  planKey: PlanKey;
  recommended?: boolean;
  audience: string;
  yearlySavings: string;
  ctaLabel: string;
  features: readonly string[];
}> = [
  {
    tier: 'Starter',
    monthly: '$29/mo',
    yearly: '$290/yr',
    planKey: STARTER_MONTHLY_PLAN,
    audience: 'Best for new or low-volume stores starting post-purchase support.',
    yearlySavings: 'Save $58 with yearly billing (2 months free).',
    ctaLabel: 'Choose Starter plan',
    features: [
      '150 included chats per month',
      'Up to 20 recipes',
      'Your own WhatsApp number',
      'Basic analytics',
    ],
  },
  {
    tier: 'Growth',
    monthly: '$69/mo',
    yearly: '$690/yr',
    planKey: GROWTH_MONTHLY_PLAN,
    recommended: true,
    audience: 'Best for active stores with daily support traffic and regular repeat orders.',
    yearlySavings: 'Save $138 with yearly billing (2 months free).',
    ctaLabel: 'Choose Growth plan',
    features: [
      '1,000 included chats per month',
      'Up to 500 recipes',
      'Your own WhatsApp number',
      'AI vision for product photos',
      'Upsell links in conversations',
    ],
  },
  {
    tier: 'Pro',
    monthly: '$169/mo',
    yearly: '$1,690/yr',
    planKey: PRO_MONTHLY_PLAN,
    audience: 'Best for high-volume operations that need advanced automation and insights.',
    yearlySavings: 'Save $338 with yearly billing (2 months free).',
    ctaLabel: 'Choose Pro plan',
    features: [
      '3,000 included chats per month',
      'Unlimited recipes',
      'Your own WhatsApp number',
      'Advanced analytics',
      'Smart re-order engine',
    ],
  },
] as const;

/** The lowest monthly price, e.g. "$29/mo", for "plans from …". */
export const STARTING_PRICE = PLAN_TIERS[0].monthly;
