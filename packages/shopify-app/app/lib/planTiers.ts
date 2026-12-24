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
  // What each line promises must match the code: the quota counts only AI
  // answers to customer messages (whatsappOutbox isBillableAiMessageKind);
  // post-delivery messages are not counted. Every plan links the store's own
  // number (linked device). There is no per-answer overage: at the quota, new
  // questions go to the team (whatsappInboundProcessor TEAM_WILL_REPLY).
  {
    tier: 'Starter',
    monthly: '$29/mo',
    yearly: '$290/yr',
    planKey: STARTER_MONTHLY_PLAN,
    audience: 'For new or small stores starting post-purchase support.',
    yearlySavings: 'Save $58 with yearly billing (2 months free).',
    ctaLabel: 'Choose Starter plan',
    features: [
      'Usage instructions on WhatsApp after every delivered order',
      '150 AI answers to customer questions per month',
      'Up to 20 products with usage guides',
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
    audience: 'For active stores with daily orders and regular repeat buyers.',
    yearlySavings: 'Save $138 with yearly billing (2 months free).',
    ctaLabel: 'Choose Growth plan',
    features: [
      'Everything in Starter',
      '1,000 AI answers to customer questions per month',
      'Up to 500 products with usage guides',
      'Understands photos customers send of their product',
      'Product link suggestions in conversations',
    ],
  },
  {
    tier: 'Pro',
    monthly: '$169/mo',
    yearly: '$1,690/yr',
    planKey: PRO_MONTHLY_PLAN,
    audience: 'For high-volume stores that want room to grow and hands-on help.',
    yearlySavings: 'Save $338 with yearly billing (2 months free).',
    ctaLabel: 'Choose Pro plan',
    features: [
      'Everything in Growth',
      '3,000 AI answers to customer questions per month',
      'Unlimited products with usage guides',
      'Customer reply rate in Analytics',
      'Priority setup and support',
    ],
  },
] as const;

/** Shown under the plans: how the quota works, so no plan reads as metered. */
export const PLAN_QUOTA_NOTE =
  'Post-delivery messages are not counted. Only AI answers to customer questions count toward the monthly quota. When it is used up, new questions go to your team with a "we\'ll reply soon" note until next month or an upgrade. No extra charges.';

/** The lowest monthly price, e.g. "$29/mo", for "plans from …". */
export const STARTING_PRICE = PLAN_TIERS[0].monthly;
