/**
 * Shopify Billing API Integration
 * Handles subscription charges and billing for Shopify apps using GraphQL API
 */

import {
  getSupabaseServiceClient,
  logger,
  recordFunnelEvent,
  SHOPIFY_FETCH_TIMEOUT_MS,
  shopifyAdminGraphqlUrl,
} from '@recete/shared';
import type { SubscriptionPlan } from './billing.js';

const SHOPIFY_API_KEY = process.env.SHOPIFY_API_KEY;
const SHOPIFY_API_SECRET = process.env.SHOPIFY_API_SECRET;
const BILLING_GRAPHQL_MAX_RETRIES = 3;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(retryAfter: string | null): number | null {
  if (!retryAfter) return null;

  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }

  const retryDate = Date.parse(retryAfter);
  if (Number.isNaN(retryDate)) {
    return null;
  }

  return Math.max(retryDate - Date.now(), 0);
}

/**
 * GraphQL Client for Shopify Admin API
 */
async function shopifyGraphQL(
  shop: string,
  accessToken: string,
  query: string,
  variables: any = {},
  attempt = 0,
): Promise<any> {
  const url = shopifyAdminGraphqlUrl(shop);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': accessToken,
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(SHOPIFY_FETCH_TIMEOUT_MS),
  });

  if (!response.ok) {
    if (response.status === 429 && attempt < BILLING_GRAPHQL_MAX_RETRIES) {
      const retryAfterMs = parseRetryAfterMs(response.headers.get('Retry-After')) ?? 5000;
      logger.warn(
        { shop, attempt: attempt + 1, retryAfterMs },
        'Shopify billing GraphQL throttled, retrying request',
      );
      await sleep(retryAfterMs);
      return shopifyGraphQL(shop, accessToken, query, variables, attempt + 1);
    }

    const errorText = await response.text();
    logger.error({ shop, status: response.status, errorText }, 'Shopify GraphQL Error');
    throw new Error('Shopify GraphQL request failed.');
  }

  return await response.json();
}

/**
 * Create a recurring charge (subscription) combined with Usage limits via GraphQL
 * This is the required method for Shopify App Store billing compliance.
 */
export async function createShopifyRecurringCharge(
  shop: string,
  accessToken: string,
  planId: SubscriptionPlan,
  planName: string,
  price: number,
  returnUrl: string,
  cappedAmount: number = 100.0, // Default $100 Capped Amount
  billingCycle: 'monthly' | 'yearly' = 'monthly'
): Promise<{ confirmationUrl: string; chargeId: number } | null> {
  try {
    const mutation = `
      mutation appSubscriptionCreate($name: String!, $returnUrl: URL!, $lineItems: [AppSubscriptionLineItemInput!]!, $test: Boolean) {
        appSubscriptionCreate(name: $name, returnUrl: $returnUrl, lineItems: $lineItems, test: $test) {
          appSubscription {
            id
          }
          confirmationUrl
          userErrors {
            field
            message
          }
        }
      }
    `;

    const variables = {
      name: planName,
      returnUrl: returnUrl,
      test: process.env.NODE_ENV !== 'production',
      lineItems: [
        {
          plan: {
            appRecurringPricingDetails: {
              price: { amount: price, currencyCode: "USD" },
              interval: billingCycle === 'yearly' ? 'ANNUAL' : 'EVERY_30_DAYS'
            }
          }
        },
        // Usage-based billing (Capped Amount) for extra AI and WhatsApp usage
        {
          plan: {
            appUsagePricingDetails: {
              cappedAmount: { amount: cappedAmount, currencyCode: "USD" },
              terms: "Extra WhatsApp message or AI token usage limit costs"
            }
          }
        }
      ]
    };

    const response = await shopifyGraphQL(shop, accessToken, mutation, variables);
    const data = response.data as any;
    const errors = response.errors as any;

    if (errors || data?.appSubscriptionCreate?.userErrors?.length > 0) {
      logger.error({ shop, errors, userErrors: data?.appSubscriptionCreate?.userErrors }, 'Failed to create App Subscription via GraphQL');
      return null;
    }

    const appSubscriptionId = data.appSubscriptionCreate.appSubscription.id;
    // Extract numeric ID from GraphQL gid (e.g. gid://shopify/AppSubscription/12345 -> 12345)
    // The previous implementation and DB expect a number
    const chargeIdMatch = appSubscriptionId.match(/(\d+)$/);
    const chargeId = chargeIdMatch ? parseInt(chargeIdMatch[1], 10) : 0;

    return {
      confirmationUrl: data.appSubscriptionCreate.confirmationUrl,
      chargeId: chargeId
    };
  } catch (error) {
    logger.error({ error, shop, planId }, 'Error creating Shopify GraphQL recurring charge');
    return null;
  }
}

/**
 * Send an App Usage Record (Kullanım Bazlı Ücretlendirme) via GraphQL
 */
export async function createShopifyUsageRecord(
  shop: string,
  accessToken: string,
  subscriptionLineItemId: string, // Provide the usage-billing subscriptionLineItemId here
  priceAmount: number,
  description: string
): Promise<boolean> {
  try {
    const mutation = `
      mutation appUsageRecordCreate($subscriptionLineItemId: ID!, $price: MoneyInput!, $description: String!) {
        appUsageRecordCreate(subscriptionLineItemId: $subscriptionLineItemId, price: $price, description: $description) {
          appUsageRecord {
            id
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    const variables = {
      subscriptionLineItemId,
      price: { amount: priceAmount, currencyCode: "USD" },
      description
    };

    const response = await shopifyGraphQL(shop, accessToken, mutation, variables);
    const data = response.data as any;
    const errors = response.errors as any;

    if (errors || data?.appUsageRecordCreate?.userErrors?.length > 0) {
      logger.error({ shop, errors, userErrors: data?.appUsageRecordCreate?.userErrors }, 'Failed to create usage record');
      return false;
    }

    return true;
  } catch (error) {
    logger.error({ error, shop }, 'Error creating app usage record');
    return false;
  }
}

/**
 * Get recurring charge status
 */
export async function getShopifyRecurringCharge(
  shop: string,
  accessToken: string,
  chargeId: number
): Promise<{
  status: 'pending' | 'accepted' | 'active' | 'declined' | 'expired' | 'cancelled';
  createdAt: string;
  updatedAt: string;
} | null> {
  try {
    const gid = `gid://shopify/AppSubscription/${chargeId}`;
    // The Admin API has no root `appSubscription` field (the old query failed
    // validation on every version, so add-on confirmation never saw an active
    // charge); subscriptions are read through `node`. AppSubscription has no
    // updatedAt, so that stays empty.
    const query = `
      query appSubscription($id: ID!) {
        node(id: $id) {
          ... on AppSubscription {
            status
            createdAt
          }
        }
      }
    `;

    const response = await shopifyGraphQL(shop, accessToken, query, { id: gid });
    const data = response.data as any;
    const errors = response.errors as any;
    const subscription = data?.node;

    if (errors || !subscription?.status) {
      logger.error({ shop, chargeId, errors }, 'Failed to get Shopify AppSubscription via GraphQL');
      return null;
    }

    const normalizedStatus = (subscription.status || '').toLowerCase();

    return {
      status: normalizedStatus as 'pending' | 'accepted' | 'active' | 'declined' | 'expired' | 'cancelled',
      createdAt: subscription.createdAt || '',
      updatedAt: '',
    };
  } catch (error) {
    logger.error({ error, shop, chargeId }, 'Error getting Shopify recurring charge');
    return null;
  }
}

/**
 * Cancel a recurring charge
 */
export async function cancelShopifyRecurringCharge(
  shop: string,
  accessToken: string,
  chargeId: number
): Promise<boolean> {
  try {
    const gid = `gid://shopify/AppSubscription/${chargeId}`;
    const mutation = `
      mutation appSubscriptionCancel($id: ID!) {
        appSubscriptionCancel(id: $id) {
          appSubscription {
            id
            status
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    const response = await shopifyGraphQL(shop, accessToken, mutation, { id: gid });
    const data = response.data as any;
    const errors = response.errors as any;

    if (errors || data?.appSubscriptionCancel?.userErrors?.length > 0) {
      logger.error({ shop, chargeId, errors, userErrors: data?.appSubscriptionCancel?.userErrors }, 'Failed to cancel Shopify AppSubscription via GraphQL');
      return false;
    }

    return true;
  } catch (error) {
    logger.error({ error, shop, chargeId }, 'Error cancelling Shopify recurring charge');
    return false;
  }
}

const WEBHOOK_STATUS_MAP: Record<string, 'trial' | 'active' | 'cancelled' | 'expired' | 'past_due'> = {
  active: 'active',
  cancelled: 'cancelled',
  expired: 'expired',
  declined: 'past_due',
  frozen: 'past_due',
  pending: 'trial',
};

/** The numeric part of an AppSubscription GID or charge id, so both forms compare equal. */
function chargeIdKey(id: string | number | null | undefined): string | null {
  if (id === null || id === undefined) return null;
  const raw = String(id).trim();
  if (!raw) return null;
  return raw.match(/\d+$/)?.[0] ?? raw;
}

/**
 * Handle Shopify billing webhook
 * Called when subscription status changes (app_subscriptions/update, and the
 * shell's subscription-sync with 'active').
 *
 * Every event used to be applied to the merchant's main plan. Now:
 * - "Add-on: ..." subscriptions are not the plan and are ignored;
 * - an unknown status is logged and ignored (it used to mean 'active');
 * - an event is applied only for the stored subscription, or when it is
 *   ACTIVE (a newly approved plan). A CANCELLED/EXPIRED/... event for some
 *   other subscription (a replaced plan, an abandoned approval) must not
 *   downgrade the merchant.
 *
 * Returns false only when the database update fails; ignored events return true.
 */
export async function handleShopifyBillingWebhook(
  merchantId: string,
  chargeId: string | number,
  status: string,
  options: { subscriptionName?: string | null } = {}
): Promise<boolean> {
  const name = options.subscriptionName?.trim() || '';
  if (name.toLowerCase().startsWith('add-on:')) {
    logger.info({ merchantId, chargeId, status, name }, 'Ignoring add-on subscription webhook');
    return true;
  }

  // Clean and lowercase the status to handle both REST ('active') and GraphQL ('ACTIVE') responses
  const normalizedStatus = String(status || '').toLowerCase().trim();
  const subscriptionStatus = WEBHOOK_STATUS_MAP[normalizedStatus];
  if (!subscriptionStatus) {
    logger.warn({ merchantId, chargeId, status }, 'Unknown Shopify subscription status; ignoring');
    return true;
  }

  const serviceClient = getSupabaseServiceClient();

  if (subscriptionStatus !== 'active') {
    const { data: merchant, error: readError } = await serviceClient
      .from('merchants')
      .select('subscription_id')
      .eq('id', merchantId)
      .maybeSingle();
    if (readError) {
      logger.error({ error: readError, merchantId, chargeId, status }, 'Failed to read merchant subscription for webhook');
      return false;
    }
    const storedKey = chargeIdKey(merchant?.subscription_id ?? null);
    if (storedKey !== chargeIdKey(chargeId)) {
      logger.info(
        { merchantId, chargeId, status, storedSubscriptionId: merchant?.subscription_id ?? null },
        'Ignoring status change for a subscription that is not the current plan'
      );
      return true;
    }
  }

  const { error } = await serviceClient
    .from('merchants')
    .update({
      subscription_status: subscriptionStatus,
      subscription_id: chargeId.toString(),
      cancelled_at: subscriptionStatus === 'cancelled' ? new Date().toISOString() : null,
    })
    .eq('id', merchantId);

  if (error) {
    logger.error({ error, merchantId, chargeId, status }, 'Failed to update subscription from webhook');
    return false;
  }

  logger.info({ merchantId, chargeId, status }, 'Subscription updated from Shopify webhook');
  if (subscriptionStatus === 'active') {
    void recordFunnelEvent(merchantId, 'plan_approved', {
      metadata: { source: 'shopify', plan: name || null },
    });
  }
  return true;
}

/**
 * Get plan price for Shopify billing
 */
export function getPlanPrice(planId: SubscriptionPlan, billingCycle: 'monthly' | 'yearly' = 'monthly'): number {
  const prices: Record<SubscriptionPlan, { monthly: number; yearly: number }> = {
    free: { monthly: 0, yearly: 0 },
    starter: { monthly: 29.00, yearly: 290.00 },
    growth: { monthly: 69.00, yearly: 690.00 },
    pro: { monthly: 169.00, yearly: 1690.00 },
    enterprise: { monthly: 0, yearly: 0 }, // Custom pricing
  };

  return billingCycle === 'yearly' ? prices[planId].yearly : prices[planId].monthly;
}
