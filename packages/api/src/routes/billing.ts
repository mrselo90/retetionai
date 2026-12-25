/**
 * Billing and Subscription Routes
 * Handles subscription management, plan changes, and billing
 */

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import { getMerchantSubscription, getPlanLimits, getAvailablePlans, updateMerchantSubscription, isSubscriptionActive } from '../lib/billing.js';
import { getCurrentUsage, getUsageHistory } from '../lib/usageTracking.js';
import { createShopifyRecurringCharge, cancelShopifyRecurringCharge, getPlanPrice } from '../lib/shopifyBilling.js';
import { ADDON_DEFINITIONS, getMerchantAddons, deactivateAddon } from '../lib/addons.js';
import { getSupabaseServiceClient, getShopifyAccessToken } from '@recete/shared';
import { logger } from '@recete/shared';
import { validateBody } from '../middleware/validation.js';
import { z } from 'zod';

/**
 * Shop and a working access token, or nothing when the shop must re-authorize.
 * Callers already answer "reconnect your Shopify store" when either is missing.
 */
async function resolveShopifyCredentials(integration: {
  id: string;
  auth_data: unknown;
}): Promise<{ shop?: string; accessToken?: string }> {
  try {
    return await getShopifyAccessToken(integration);
  } catch (error) {
    logger.warn({ error }, 'Shopify access token unavailable for billing');
    return {};
  }
}

const billing = new Hono();

// All routes require authentication
billing.use('/*', authMiddleware);

/**
 * Get current subscription
 * GET /api/billing/subscription
 */
billing.get('/subscription', async (c) => {
  const merchantId = c.get('merchantId');

  const subscription = await getMerchantSubscription(merchantId);

  if (!subscription) {
    return c.json({ error: 'Subscription not found' }, 404);
  }

  const limits = await getPlanLimits(merchantId);
  const usage = await getCurrentUsage(merchantId);

  return c.json({
    subscription,
    limits,
    usage,
  });
});

/**
 * Get current usage
 * GET /api/billing/usage
 */
billing.get('/usage', async (c) => {
  const merchantId = c.get('merchantId');

  const usage = await getCurrentUsage(merchantId);
  const limits = await getPlanLimits(merchantId);

  return c.json({
    usage,
    limits,
    percentage: {
      messages: limits && limits.messages_per_month > 0
        ? Math.round((usage.messagesSent / limits.messages_per_month) * 100)
        : 0,
      apiCalls: limits && limits.api_calls_per_hour > 0
        ? Math.round((usage.apiCalls / limits.api_calls_per_hour) * 100)
        : 0,
      storage: limits && limits.storage_gb > 0
        ? Math.round((usage.storageBytes / (limits.storage_gb * 1024 * 1024 * 1024)) * 100)
        : 0,
    },
  });
});

/**
 * Get usage history
 * GET /api/billing/usage/history?months=6
 */
billing.get('/usage/history', async (c) => {
  const merchantId = c.get('merchantId');
  const months = parseInt(c.req.query('months') || '6', 10);

  const history = await getUsageHistory(merchantId, months);

  return c.json({ history });
});

/**
 * Get available plans
 * GET /api/billing/plans
 */
billing.get('/plans', async (c) => {
  const plans = await getAvailablePlans();

  return c.json({ plans });
});

/**
 * Start subscription (Shopify)
 * POST /api/billing/subscribe
 * Body: { planId: 'starter' | 'growth' | 'pro', billingCycle: 'monthly' | 'yearly' }
 */
const subscribeSchema = z.object({
  planId: z.enum(['starter', 'growth', 'pro', 'enterprise']),
  billingCycle: z.enum(['monthly', 'yearly']).optional().default('monthly'),
});

billing.post('/subscribe', validateBody(subscribeSchema), async (c) => {
  const merchantId = c.get('merchantId');
  const body = c.get('validatedBody') as z.infer<typeof subscribeSchema>;
  const { planId, billingCycle } = body;

  // Get merchant's Shopify integration
  const serviceClient = getSupabaseServiceClient();
  const { data: integration, error: integrationError } = await serviceClient
    .from('integrations')
    .select('id, auth_data')
    .eq('merchant_id', merchantId)
    .eq('provider', 'shopify')
    .eq('status', 'active')
    .single();

  if (integrationError || !integration) {
    return c.json({
      error: 'Shopify integration not found',
      message: 'Please connect your Shopify store first',
    }, 400);
  }

  const { shop, accessToken } = await resolveShopifyCredentials(integration);

  if (!shop || !accessToken) {
    return c.json({
      error: 'Shopify credentials not found',
      message: 'Please reconnect your Shopify store',
    }, 400);
  }

  // Get plan price
  const price = getPlanPrice(planId, billingCycle);
  const planName = `${planId.charAt(0).toUpperCase() + planId.slice(1)} Plan (${billingCycle})`;

  // Create return URL (where user is redirected after accepting charge)
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const returnUrl = `${frontendUrl}/dashboard/settings?billing=success`;

  // Create recurring charge in Shopify (pass billingCycle for correct interval)
  const chargeResult = await createShopifyRecurringCharge(
    shop,
    accessToken,
    planId,
    planName,
    price,
    returnUrl,
    100.0, // default capped amount
    billingCycle
  );

  if (!chargeResult) {
    return c.json({
      error: 'Failed to create subscription',
      message: 'Could not create Shopify billing charge',
    }, 500);
  }

  // Update merchant subscription status to pending
  await updateMerchantSubscription(merchantId, {
    plan: planId,
    status: 'trial', // Will be updated to 'active' when webhook confirms
    subscriptionId: chargeResult.chargeId.toString(),
    billingProvider: 'shopify',
  });

  return c.json({
    message: 'Subscription created',
    confirmationUrl: chargeResult.confirmationUrl,
    chargeId: chargeResult.chargeId,
  });
});

/** The numeric part of a charge id or AppSubscription GID, for comparing the two forms. */
function chargeIdKey(id: string | number | null | undefined): string | null {
  if (id === null || id === undefined) return null;
  const raw = String(id).trim();
  if (!raw) return null;
  return raw.match(/\d+$/)?.[0] ?? raw;
}

const SHOPIFY_CANCEL_FAILED = {
  error: 'ShopifyCancelFailed',
  message: 'Shopify did not cancel the charge. Nothing was changed. Try again, or cancel from Shopify.',
} as const;

type ShopifyCredentials = { shop: string; accessToken: string };

async function getShopifyCredentials(merchantId: string): Promise<ShopifyCredentials | null> {
  const { data: integration } = await getSupabaseServiceClient()
    .from('integrations')
    .select('id, auth_data')
    .eq('merchant_id', merchantId)
    .eq('provider', 'shopify')
    .eq('status', 'active')
    .maybeSingle();
  if (!integration) return null;
  const { shop, accessToken } = await resolveShopifyCredentials(integration);
  return shop && accessToken ? { shop, accessToken } : null;
}

/** True once Shopify confirms the charge is cancelled. */
async function cancelCharge(shopify: ShopifyCredentials, chargeId: string | number): Promise<boolean> {
  const id = Number(chargeIdKey(chargeId));
  return Number.isSafeInteger(id) && id > 0
    ? cancelShopifyRecurringCharge(shopify.shop, shopify.accessToken, id)
    : false;
}

/**
 * Cancel subscription
 * POST /api/billing/cancel
 */
billing.post('/cancel', async (c) => {
  const merchantId = c.get('merchantId');

  const subscription = await getMerchantSubscription(merchantId);

  if (!subscription || !subscription.subscriptionId) {
    return c.json({ error: 'No active subscription found' }, 400);
  }

  // Recete's own record changes only once Shopify has stopped charging: marking
  // the plan cancelled after a refusal left the store paying for nothing.
  if (subscription.billingProvider === 'shopify') {
    const shopify = await getShopifyCredentials(merchantId);
    if (!shopify || !(await cancelCharge(shopify, subscription.subscriptionId))) {
      return c.json(SHOPIFY_CANCEL_FAILED, 502);
    }

    // Also cancel any active add-on charges to prevent orphaned billing
    const planCharge = chargeIdKey(subscription.subscriptionId);
    for (const addon of await getMerchantAddons(merchantId)) {
      if (addon.status !== 'active' || !addon.billing_charge_id) continue;
      const cancelled =
        chargeIdKey(addon.billing_charge_id) === planCharge ||
        (await cancelCharge(shopify, addon.billing_charge_id));
      if (cancelled) {
        await deactivateAddon(merchantId, addon.addon_key);
        logger.info({ merchantId, addonKey: addon.addon_key }, 'Addon cancelled with main plan');
      } else {
        // Left active, so it can be cancelled again.
        logger.error({ merchantId, addonKey: addon.addon_key }, 'Failed to cancel addon during plan cancellation');
      }
    }
  }

  // Update subscription status
  await updateMerchantSubscription(merchantId, {
    status: 'cancelled',
    cancelledAt: new Date(),
  });

  return c.json({
    message: 'Subscription cancelled',
  });
});



// ============================================================================
// ADD-ON MODULE ROUTES
// ============================================================================

/**
 * List available add-ons with merchant's current status
 * GET /api/billing/addons
 */
billing.get('/addons', async (c) => {
  const merchantId = c.get('merchantId');

  // Gracefully handle missing subscription - always return addon list (Shopify standard)
  let subscription = null;
  try { subscription = await getMerchantSubscription(merchantId); } catch (_) { /* show locked */ }

  let merchantAddons: any[] = [];
  try { merchantAddons = await getMerchantAddons(merchantId); } catch (_) { /* non-critical */ }

  const addonStatusMap = new Map(merchantAddons.map((a) => [a.addon_key, a]));

  // Shopify pattern: ALWAYS return all addon definitions, never hide them.
  // planAllowed=false = locked with upgrade CTA, not invisible.
  // Trial merchants get planAllowed=true so they can test the full product.
  const addons = Object.values(ADDON_DEFINITIONS).map((def) => {
    const merchantAddon = addonStatusMap.get(def.key);
    const planAllowed = subscription
      ? def.requiredPlan.includes(subscription.plan)
      || subscription.status === 'trial'
      || merchantAddon?.status === 'active'
      : false;

    return {
      ...def,
      status: merchantAddon?.status || 'inactive',
      activatedAt: merchantAddon?.activated_at || null,
      planAllowed,
      // False until add-ons can be bought (ADDONS_UNAVAILABLE below).
      purchasable: false,
    };
  });

  return c.json({ addons });
});

/**
 * Add-ons cannot be bought yet. Plans are sold through Shopify Managed
 * Pricing; subscribe used to run appSubscriptionCreate, which made a second
 * app subscription next to the plan, sent the merchant back outside the
 * Shopify admin and was never confirmed. Confirm accepted any active charge
 * id, the main plan's included. Both now answer 409 until add-ons have a
 * billing flow of their own.
 */
const ADDONS_UNAVAILABLE = {
  error: 'AddonsUnavailable',
  message: 'Add-ons are not available yet',
} as const;

/**
 * POST /api/billing/addons/:key/subscribe
 */
billing.post('/addons/:key/subscribe', async (c) => {
  if (!ADDON_DEFINITIONS[c.req.param('key')]) {
    return c.json({ error: 'Add-on not found' }, 404);
  }
  return c.json(ADDONS_UNAVAILABLE, 409);
});

/**
 * GET /api/billing/addons/:key/confirm?charge_id=...
 */
billing.get('/addons/:key/confirm', async (c) => {
  if (!ADDON_DEFINITIONS[c.req.param('key')]) {
    return c.json({ error: 'Add-on not found' }, 404);
  }
  return c.json(ADDONS_UNAVAILABLE, 409);
});

/**
 * Cancel an add-on subscription
 * POST /api/billing/addons/:key/cancel
 */
billing.post('/addons/:key/cancel', async (c) => {
  const merchantId = c.get('merchantId');
  const addonKey = c.req.param('key');

  const definition = ADDON_DEFINITIONS[addonKey];
  if (!definition) {
    return c.json({ error: 'Add-on not found' }, 404);
  }

  const merchantAddons = await getMerchantAddons(merchantId);
  const addon = merchantAddons.find((a) => a.addon_key === addonKey);

  if (!addon || addon.status !== 'active') {
    return c.json({ error: 'Add-on is not active' }, 400);
  }

  // An add-on's charge id came from the client-supplied confirm call, so it
  // can be the main plan's subscription. Cancelling it here would cancel the
  // store's plan; in that case only the add-on row is deactivated.
  const subscription = await getMerchantSubscription(merchantId);
  const chargeIsMainPlan =
    !!addon.billing_charge_id &&
    chargeIdKey(addon.billing_charge_id) === chargeIdKey(subscription?.subscriptionId);
  if (chargeIsMainPlan) {
    logger.warn({ merchantId, addonKey }, 'Add-on charge is the main plan subscription; not cancelling it');
  }

  if (addon.billing_charge_id && !chargeIsMainPlan) {
    const shopify = await getShopifyCredentials(merchantId);
    if (!shopify || !(await cancelCharge(shopify, addon.billing_charge_id))) {
      return c.json(SHOPIFY_CANCEL_FAILED, 502);
    }
  }

  const deactivated = await deactivateAddon(merchantId, addonKey);

  if (!deactivated) {
    return c.json({ error: 'Failed to deactivate add-on' }, 500);
  }

  return c.json({ message: 'Add-on cancelled', addon: addonKey });
});

export default billing;
