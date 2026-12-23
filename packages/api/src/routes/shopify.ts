/**
 * Shopify OAuth and webhook routes
 */

import { Hono } from 'hono';
import {
  getSupabaseServiceClient,
  getShopifyAccessToken,
  buildApiOwnedShopifyAuthData,
  buildShellOwnedShopifyAuthData,
  ShopifyReauthRequiredError,
  recordFunnelEvent,
  type ShopifyAuthData,
} from '@recete/shared';
import { authMiddleware } from '../middleware/auth.js';
import {
  fetchShopifyProducts,
  exchangeSessionToken,
  getShopifyAuthUrl,
  verifyShopifyHmac,
  exchangeCodeForToken,
} from '../lib/shopify.js';
import { verifyShopifySessionToken } from '../lib/shopifySession.js';
import { createShopifyOAuthState, verifyShopifyOAuthState } from '../lib/shopifyOAuthState.js';
import { findShopifyIntegration } from '../lib/shopifyIntegrationLookup.js';
import { getMerchantSubscription } from '../lib/billing.js';
import {
  getCachedApiResponse,
  invalidateMerchantOverviewCache,
  setCachedApiResponse,
} from '../lib/cache.js';
import { handleShopifyBillingWebhook } from '../lib/shopifyBilling.js';
import { logger } from '@recete/shared';
import * as crypto from 'crypto';
import { matchesAnySecret } from '../lib/safeCompare.js';

const shopify = new Hono();

function verifyInternalSecret(c: any) {
  const expectedSecrets = [
    process.env.INTERNAL_SERVICE_SECRET?.trim(),
    process.env.PLATFORM_INTERNAL_SECRET?.trim(),
  ].filter((value): value is string => Boolean(value));
  const providedSecret = c.req.header('X-Internal-Secret')?.trim() || '';

  if (expectedSecrets.length === 0) {
    return { ok: false as const, status: 500 as const, error: 'Internal auth is not configured' };
  }

  if (!matchesAnySecret(providedSecret, expectedSecrets)) {
    return {
      ok: false as const,
      status: 403 as const,
      error: 'Forbidden: Invalid internal secret',
    };
  }

  return { ok: true as const };
}

// Keep this aligned with `packages/shopify-app/shopify.app.toml` managed-install scopes.
const SHOPIFY_OAUTH_SCOPES = [
  'read_products',
  'read_orders',
  'read_fulfillments',
  'read_customers',
  'write_webhooks',
];

async function reactivateMerchantForShopifyInstall(
  merchantId: string,
  serviceClient: ReturnType<typeof getSupabaseServiceClient>
) {
  const { data: merchant } = await serviceClient
    .from('merchants')
    .select('subscription_status')
    .eq('id', merchantId)
    .maybeSingle();

  const status =
    typeof merchant?.subscription_status === 'string' ? merchant.subscription_status : null;

  if (status === 'active' || status === 'trial') {
    return;
  }

  const { error: merchantUpdateError } = await serviceClient
    .from('merchants')
    .update({
      subscription_status: 'trial',
      cancelled_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', merchantId);

  if (merchantUpdateError) {
    logger.error(
      { merchantUpdateError, merchantId },
      'Failed to reactivate merchant subscription during Shopify install'
    );
  }
}

class ShopifyInstallError extends Error {}

/**
 * Find the shop's merchant, or create it — exactly once.
 *
 * Both provisioning paths (the shell's install-sync and the session-token route)
 * used to do this inline, and both created a new merchant whenever their lookup
 * came back empty — including when it came back empty because the query FAILED.
 * With two rows for a shop that was every time, so each app open added a
 * merchant. See lib/shopifyIntegrationLookup.ts for the full chain.
 *
 * Now:
 * - A failed lookup throws. It never falls through to "create".
 * - Two requests racing on a first install (afterAuth and bootstrap land together)
 *   cannot both create: migration 045's unique index turns the loser's insert into
 *   a 23505, and the loser adopts the winner's row instead.
 * - If the integration insert fails, the merchant just created is removed rather
 *   than left behind as an orphan with no way in.
 */
async function ensureShopifyInstall(
  serviceClient: ReturnType<typeof getSupabaseServiceClient>,
  authData: ShopifyAuthData
): Promise<{ merchantId: string; created: boolean }> {
  const { shop } = authData;

  const adopt = async (integrationId: string, merchantId: string) => {
    const { error: updateError } = await serviceClient
      .from('integrations')
      .update({
        status: 'active',
        auth_type: 'oauth',
        auth_data: authData,
        updated_at: new Date().toISOString(),
      })
      .eq('id', integrationId);
    if (updateError) {
      logger.error({ updateError, shop }, 'Failed to refresh Shopify integration');
      throw new ShopifyInstallError('Failed to update integration');
    }
    await reactivateMerchantForShopifyInstall(merchantId, serviceClient);
    return { merchantId, created: false };
  };

  const found = await findShopifyIntegration(serviceClient, shop);
  if (found.error) {
    logger.error(
      { error: found.error, shop },
      'Shopify integration lookup failed; refusing to provision'
    );
    throw new ShopifyInstallError('Integration lookup failed');
  }
  if (found.integration) {
    return adopt(found.integration.id, found.integration.merchant_id);
  }

  const merchantId = crypto.randomUUID();
  const { error: merchantError } = await serviceClient
    .from('merchants')
    .insert({ id: merchantId, name: shop.replace('.myshopify.com', '') });
  if (merchantError) {
    logger.error({ merchantError, shop }, 'Failed to create merchant for Shopify install');
    throw new ShopifyInstallError('Failed to create merchant');
  }

  const { error: integrationError } = await serviceClient.from('integrations').insert({
    merchant_id: merchantId,
    provider: 'shopify',
    status: 'active',
    auth_type: 'oauth',
    auth_data: authData,
  });

  if (integrationError) {
    // Whatever happened, the merchant row we just made has no integration and
    // nothing will ever find it again. Remove it.
    await serviceClient.from('merchants').delete().eq('id', merchantId);

    if (integrationError.code === '23505') {
      // Lost the race to a concurrent install of the same shop. Use theirs.
      const winner = await findShopifyIntegration(serviceClient, shop);
      if (winner.error || !winner.integration) {
        logger.error({ error: winner.error, shop }, 'Shopify install race: winner not found');
        throw new ShopifyInstallError('Failed to resolve concurrent install');
      }
      logger.info({ shop }, 'Shopify install race resolved by adopting existing integration');
      return adopt(winner.integration.id, winner.integration.merchant_id);
    }

    logger.error({ integrationError, shop }, 'Failed to create Shopify integration');
    throw new ShopifyInstallError('Failed to create integration');
  }

  return { merchantId, created: true };
}

/**
 * Official Shopify shell install sync.
 * POST /api/integrations/shopify/install-sync
 */
shopify.post('/install-sync', async (c) => {
  const internal = verifyInternalSecret(c);
  if (!internal.ok) {
    return c.json({ error: internal.error }, internal.status);
  }

  try {
    const body = (await c.req.json()) as {
      shop?: string;
      accessToken?: string;
      scope?: string | null;
      expires?: string | null;
    };

    const shopRaw = body.shop?.trim();
    const accessToken = body.accessToken?.trim();
    const scope = body.scope?.trim() || null;
    const expires =
      typeof body.expires === 'string' && Number.isFinite(Date.parse(body.expires))
        ? body.expires
        : null;

    if (!shopRaw || !accessToken) {
      return c.json({ error: 'shop and accessToken are required' }, 400);
    }

    const shop = shopRaw.includes('.myshopify.com') ? shopRaw : `${shopRaw}.myshopify.com`;
    const serviceClient = getSupabaseServiceClient();

    // The Shopify app owns this token chain (it holds the refresh token); see shopifyToken.ts.
    const { merchantId, created } = await ensureShopifyInstall(
      serviceClient,
      buildShellOwnedShopifyAuthData(shop, accessToken, scope, expires)
    );
    // First call wins: later syncs (every reinstall and token refresh) are no-ops.
    void recordFunnelEvent(merchantId, 'app_installed', { metadata: { source: 'install_sync', shop } });

    return c.json({ ok: true, created, merchantId });
  } catch (err) {
    if (err instanceof ShopifyInstallError) {
      return c.json({ error: err.message }, 500);
    }
    logger.error({ err }, 'Shopify install sync error');
    return c.json({ error: 'Failed to sync Shopify install' }, 500);
  }
});

const SUBSCRIPTION_SETTLE_MS = 10 * 60_000;

/**
 * The shell saw an ACTIVE subscription in Shopify (billing.check) for this shop.
 * POST /api/integrations/shopify/subscription-sync
 *
 * The API otherwise only learns about a paid plan from the app_subscriptions/update
 * webhook. When that webhook was missed (receteshop: Shopify said Growth was
 * active, the merchant stayed "trial"), the paid-plan gate blocked the store's
 * AI and messages. With `inactive: true` the shell reports the opposite: Shopify
 * has no active subscription. That ends a plan whose cancellation webhook was
 * missed, but only one Shopify billed (it has a subscription id), and not
 * right after a change, when billing.check may still be behind the webhook.
 */
shopify.post('/subscription-sync', async (c) => {
  const internal = verifyInternalSecret(c);
  if (!internal.ok) {
    return c.json({ error: internal.error }, internal.status);
  }

  try {
    const body = (await c.req.json()) as { shop?: string; subscriptionId?: string; inactive?: boolean };
    const inactive = body.inactive === true;
    const shopRaw = body.shop?.trim();
    const subscriptionId = body.subscriptionId?.trim();
    if (!shopRaw || (!subscriptionId && !inactive)) {
      return c.json({ error: 'shop and subscriptionId are required' }, 400);
    }
    const shop = shopRaw.includes('.myshopify.com') ? shopRaw : `${shopRaw}.myshopify.com`;

    const serviceClient = getSupabaseServiceClient();
    const found = await findShopifyIntegration(serviceClient, shop, { activeOnly: true });
    if (found.error) {
      logger.error({ error: found.error, shop }, 'Subscription sync: integration lookup failed');
      return c.json({ error: 'Lookup failed' }, 500);
    }
    if (!found.integration) {
      return c.json({ error: 'Shop not found' }, 404);
    }

    const merchantId = found.integration.merchant_id;
    if (inactive) {
      const { data: merchant, error } = await serviceClient
        .from('merchants')
        .select('subscription_id, subscription_status, updated_at')
        .eq('id', merchantId)
        .maybeSingle();
      if (error) {
        logger.error({ error, merchantId }, 'Subscription sync: merchant lookup failed');
        return c.json({ error: 'Lookup failed' }, 500);
      }
      const settled = Date.now() - Date.parse(merchant?.updated_at ?? '') > SUBSCRIPTION_SETTLE_MS;
      if (!merchant?.subscription_id || merchant.subscription_status !== 'active' || !settled) {
        return c.json({ ok: true, changed: false });
      }
      if (!(await handleShopifyBillingWebhook(merchantId, merchant.subscription_id, 'cancelled'))) {
        return c.json({ error: 'Failed to update subscription' }, 500);
      }
      await invalidateMerchantOverviewCache(merchantId);
      logger.warn({ merchantId, shop }, 'Shopify has no active subscription; plan ended');
      return c.json({ ok: true, changed: true });
    }

    const chargeId = subscriptionId!.match(/\d+$/)?.[0] ?? subscriptionId!;
    const ok = await handleShopifyBillingWebhook(merchantId, chargeId, 'active');
    if (!ok) {
      return c.json({ error: 'Failed to update subscription' }, 500);
    }
    await invalidateMerchantOverviewCache(merchantId);
    logger.info({ merchantId, shop }, 'Subscription synced from Shopify billing check');
    return c.json({ ok: true });
  } catch (err) {
    logger.error({ err }, 'Shopify subscription sync error');
    return c.json({ error: 'Failed to sync subscription' }, 500);
  }
});

/** Sentiment rows averaged for the overview (most recent first). */
const OVERVIEW_SENTIMENT_SAMPLE = 1000;

async function buildMerchantOverviewResponse(
  c: any,
  merchantId: string,
  integration: any,
  shop: string
) {
  try {
    const cacheKey = `shopify-merchant-overview:${merchantId}:${shop}`;
    const cached = await getCachedApiResponse(cacheKey);
    if (cached) {
      return c.json(cached);
    }

    const serviceClient = getSupabaseServiceClient();
    const [
      merchantResult,
      ordersCountResult,
      activeUsersCountResult,
      productsCountResult,
      productRowsResult,
      integrationsResult,
      recentOrdersResult,
      previewUsageResult,
      dataRequestsResult,
    ] = await Promise.all([
      serviceClient
        .from('merchants')
        .select(
          'id, name, created_at, subscription_plan, subscription_status, trial_ends_at, notification_phone, persona_settings'
        )
        .eq('id', merchantId)
        .maybeSingle(),
      serviceClient
        .from('orders')
        .select('*', { count: 'exact', head: true })
        .eq('merchant_id', merchantId),
      serviceClient
        .from('users')
        .select('*', { count: 'exact', head: true })
        .eq('merchant_id', merchantId)
        .eq('consent_status', 'opt_in'),
      serviceClient
        .from('products')
        .select('*', { count: 'exact', head: true })
        .eq('merchant_id', merchantId),
      serviceClient
        .from('products')
        .select('id, name, external_id, updated_at, created_at')
        .eq('merchant_id', merchantId)
        .order('updated_at', { ascending: false })
        .limit(6),
      serviceClient
        .from('integrations')
        .select('id, provider, status, updated_at')
        .eq('merchant_id', merchantId)
        .order('provider', { ascending: true }),
      serviceClient
        .from('orders')
        .select('id, external_order_id, status, created_at, delivery_date')
        .eq('merchant_id', merchantId)
        .order('created_at', { ascending: false })
        .limit(5),
      // Products drafted in the pre-plan preview (migration 056). An error
      // (table not there yet) reads as none.
      serviceClient
        .from('merchant_preview_usage')
        .select('draft_keys')
        .eq('merchant_id', merchantId)
        .maybeSingle(),
      serviceClient
        .from('gdpr_exports')
        .select('id', { count: 'exact', head: true })
        .eq('merchant_id', merchantId)
        .eq('status', 'ready'),
    ]);

    if (merchantResult.error || !merchantResult.data) {
      return c.json({ error: 'Merchant not found' }, 404);
    }

    // Counts only: this used to load every conversation with its full history
    // (and every sentiment row) on each overview request. A conversation counts
    // as answered once it holds a second message (history->1 exists).
    const [
      { count: conversationTotal },
      { count: resolvedConversationTotal },
      { data: analyticsEvents },
      { count: returnedOrders },
      { count: preventedReturns },
    ] = await Promise.all([
        serviceClient
          .from('conversations')
          .select('id, users!inner(merchant_id)', { count: 'exact', head: true })
          .eq('users.merchant_id', merchantId),
        serviceClient
          .from('conversations')
          .select('id, users!inner(merchant_id)', { count: 'exact', head: true })
          .eq('users.merchant_id', merchantId)
          .not('history->1', 'is', null),
        // Average over the most recent scores, not the whole table.
        serviceClient
          .from('analytics_events')
          .select('sentiment_score')
          .eq('merchant_id', merchantId)
          .not('sentiment_score', 'is', null)
          .order('created_at', { ascending: false })
          .limit(OVERVIEW_SENTIMENT_SAMPLE),
        serviceClient
          .from('orders')
          .select('*', { count: 'exact', head: true })
          .eq('merchant_id', merchantId)
          .eq('status', 'returned'),
        serviceClient
          .from('return_prevention_attempts')
          .select('id', { count: 'exact', head: true })
          .eq('merchant_id', merchantId)
          .eq('outcome', 'prevented'),
      ]);

    const conversationCount = conversationTotal || 0;
    const resolvedConversationCount = resolvedConversationTotal || 0;
    const responseRate =
      conversationCount > 0 ? Math.round((resolvedConversationCount / conversationCount) * 100) : 0;

    const avgSentiment =
      analyticsEvents && analyticsEvents.length > 0
        ? analyticsEvents.reduce(
            (sum: number, event: any) => sum + (Number(event.sentiment_score) || 0),
            0
          ) / analyticsEvents.length
        : 0;

    const totalOrders = ordersCountResult.count || 0;
    const returnRate =
      totalOrders > 0 ? Math.round(((returnedOrders || 0) / totalOrders) * 100) : 0;

    let subscription = null;
    try {
      subscription = await getMerchantSubscription(merchantId);
    } catch (error) {
      logger.warn(
        { error, merchantId },
        'Failed to resolve merchant subscription for Shopify overview'
      );
    }

    const payload = {
      merchant: merchantResult.data,
      shop,
      integration: {
        id: integration.id,
        provider: integration.provider,
        status: integration.status,
        updated_at: integration.updated_at,
      },
      subscription,
      metrics: {
        totalOrders,
        activeUsers: activeUsersCountResult.count || 0,
        totalProducts: productsCountResult.count || 0,
        responseRate,
      },
      analytics: {
        avgSentiment: Math.round(avgSentiment * 100) / 100,
        returnRate,
        preventedReturns: preventedReturns || 0,
        totalConversations: conversationCount,
        resolvedConversations: resolvedConversationCount,
      },
      settings: {
        notificationPhone: (merchantResult.data as any).notification_phone || null,
        personaSettings: (merchantResult.data as any).persona_settings || {},
      },
      integrations: integrationsResult.data || [],
      products: productRowsResult.data || [],
      recentOrders: recentOrdersResult.data || [],
      openDataRequests: dataRequestsResult.count || 0,
      preview: {
        draftKeys: Array.isArray((previewUsageResult.data as any)?.draft_keys)
          ? ((previewUsageResult.data as any).draft_keys as unknown[]).map(String)
          : [],
      },
    };

    await setCachedApiResponse(cacheKey, payload, 15);
    return c.json(payload);
  } catch (err) {
    logger.error({ err, merchantId, shop }, 'Shopify merchant overview error');
    return c.json({ error: 'Failed to load merchant overview' }, 500);
  }
}

/**
 * Merchant overview for Shopify shell.
 * GET /api/integrations/shopify/merchant-overview
 */
shopify.get('/merchant-overview', authMiddleware, async (c) => {
  try {
    const serviceClient = getSupabaseServiceClient();
    const authMethod = c.get('authMethod') as 'jwt' | 'shopify' | 'internal' | undefined;
    const merchantId = c.get('merchantId') as string | undefined;

    if (!merchantId) {
      return c.json({ error: 'Unauthorized: Missing merchant context' }, 401);
    }

    if (authMethod === 'internal') {
      const shopRaw =
        c.req.query('shop')?.trim() || c.req.header('X-Internal-Shop-Domain')?.trim() || '';
      if (!shopRaw) {
        return c.json({ error: 'shop is required' }, 400);
      }

      const shop = shopRaw.includes('.myshopify.com') ? shopRaw : `${shopRaw}.myshopify.com`;
      const { data: integration, error: integrationError } = await serviceClient
        .from('integrations')
        .select('id, merchant_id, status, provider, auth_data, updated_at')
        .eq('merchant_id', merchantId)
        .eq('provider', 'shopify')
        .contains('auth_data', { shop })
        .maybeSingle();

      if (integrationError) {
        logger.error(
          { integrationError, merchantId, shop },
          'Failed to load Shopify integration for merchant overview'
        );
        return c.json({ error: 'Failed to load integration' }, 500);
      }

      if (!integration) {
        return c.json({ error: 'Integration not found' }, 404);
      }

      return buildMerchantOverviewResponse(c, merchantId, integration, shop);
    }

    const { data: integration, error: integrationError } = await serviceClient
      .from('integrations')
      .select('id, merchant_id, status, provider, auth_data, updated_at')
      .eq('merchant_id', merchantId)
      .eq('provider', 'shopify')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (integrationError) {
      logger.error(
        { integrationError, merchantId },
        'Failed to load Shopify integration for merchant overview'
      );
      return c.json({ error: 'Failed to load integration' }, 500);
    }

    if (!integration) {
      return c.json({ error: 'Integration not found' }, 404);
    }

    const shop =
      typeof integration.auth_data?.shop === 'string' ? integration.auth_data.shop : null;
    if (!shop) {
      return c.json({ error: 'Integration shop is missing' }, 500);
    }

    return buildMerchantOverviewResponse(c, merchantId, integration, shop);
  } catch (err) {
    logger.error({ err }, 'Shopify merchant overview auth error');
    return c.json({ error: 'Failed to load merchant overview' }, 500);
  }
});

/**
 * Start Shopify OAuth (standalone connect from Integrations page)
 * POST /api/integrations/shopify/auth
 * Body: { shop: "store.myshopify.com" }
 * Returns: { authUrl } — redirect user to this URL
 */
shopify.post('/auth', authMiddleware, async (c) => {
  try {
    const body = (await c.req.json()) as { shop?: string };
    const shopRaw = body?.shop?.trim();
    if (!shopRaw) {
      return c.json({ error: 'shop is required' }, 400);
    }
    const shopLower = shopRaw.toLowerCase();
    const shop = shopLower.includes('.myshopify.com') ? shopLower : `${shopLower}.myshopify.com`;
    // The state is bound to this exact domain, which must match the `shop` Shopify sends back.
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)) {
      return c.json({ error: 'shop must be a *.myshopify.com domain' }, 400);
    }
    const merchantId = c.get('merchantId') as string;
    const state = createShopifyOAuthState(merchantId, shop);
    const authUrl = getShopifyAuthUrl(shop, SHOPIFY_OAUTH_SCOPES, state);
    return c.json({ authUrl });
  } catch (err) {
    logger.error({ err }, 'Shopify auth URL error');
    return c.json({ error: 'Failed to build auth URL' }, 500);
  }
});

/** Error redirect for the OAuth callback: a fixed message and a stable code, never internal error text. */
function oauthErrorRedirect(redirectBase: string, code: string, message: string): string {
  return `${redirectBase}/shopify/callback?error=${encodeURIComponent(message)}&code=${encodeURIComponent(code)}`;
}

/**
 * Shopify OAuth callback (Shopify redirects here after merchant approves)
 * GET /api/integrations/shopify/oauth/callback?code=...&shop=...&state=...&hmac=...
 * Exchanges code for token, saves/updates integration for merchant in state, redirects to frontend.
 */
shopify.get('/oauth/callback', async (c) => {
  const frontendUrl =
    process.env.FRONTEND_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
  const redirectBase = `${frontendUrl}/en/dashboard/integrations`;
  try {
    const query = c.req.query();
    const hmac = query.hmac;
    const code = query.code;
    const shop = query.shop;
    const state = query.state;
    if (!hmac || !code || !shop || !state) {
      const errMsg = encodeURIComponent('Missing code, shop, state, or hmac');
      return c.redirect(`${redirectBase}/shopify/callback?error=${errMsg}`);
    }
    const queryRecord: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) {
      if (typeof v === 'string') queryRecord[k] = v;
    }
    if (!verifyShopifyHmac(queryRecord)) {
      return c.redirect(
        `${redirectBase}/shopify/callback?error=${encodeURIComponent('Invalid HMAC')}`
      );
    }
    const merchantId = verifyShopifyOAuthState(state, shop);
    if (!merchantId) {
      return c.redirect(
        `${redirectBase}/shopify/callback?error=${encodeURIComponent('Invalid state')}`
      );
    }
    const tokenData = await exchangeCodeForToken(shop, code);
    const serviceClient = getSupabaseServiceClient();
    const { data: existing } = await serviceClient
      .from('integrations')
      .select('id')
      .eq('merchant_id', merchantId)
      .eq('provider', 'shopify')
      .maybeSingle();
    const authData = buildApiOwnedShopifyAuthData(shop, tokenData);
    // The write used to be fire-and-forget, so a failed save (including a shop
    // already linked to another merchant, 23505 on migration 045's unique index)
    // still redirected with success=true.
    const { error: saveError } = existing
      ? await serviceClient
          .from('integrations')
          .update({ status: 'active', auth_data: authData, updated_at: new Date().toISOString() })
          .eq('id', existing.id)
      : await serviceClient.from('integrations').insert({
          merchant_id: merchantId,
          provider: 'shopify',
          status: 'active',
          auth_type: 'oauth',
          auth_data: authData,
        });
    if (saveError) {
      const alreadyLinked = saveError.code === '23505';
      logger.error(
        { code: saveError.code, merchantId, shop },
        'Shopify OAuth callback: failed to save integration'
      );
      return c.redirect(
        oauthErrorRedirect(
          redirectBase,
          alreadyLinked ? 'shop_already_linked' : 'integration_save_failed',
          alreadyLinked
            ? 'This Shopify store is already connected to another Recete account.'
            : 'Could not save the Shopify connection. Please try again.'
        )
      );
    }
    return c.redirect(
      `${redirectBase}/shopify/callback?success=true&message=${encodeURIComponent('Shopify connected')}`
    );
  } catch (err) {
    logger.error({ err }, 'Shopify OAuth callback error');
    return c.redirect(
      oauthErrorRedirect(redirectBase, 'connection_failed', 'Shopify connection failed. Please try again.')
    );
  }
});

/**
 * Subscribe to Shopify webhooks
 * POST /api/integrations/shopify/webhooks/subscribe
 * Note: With Shopify Managed Installation (packages/shopify-app/shopify.app.toml), this is largely redundant
 * but good for re-registering if needed.
 */
shopify.post('/webhooks/subscribe', authMiddleware, async (c) => {
  // ... (keep existing logic or simplified)
  // For now, minimizing changes to this endpoint as it might still be useful
  return c.json({ message: 'Webhooks are managed by Shopify App config' });
});

/**
 * Get Shopify store products (Admin GraphQL) for product→recipe mapping
 * GET /api/integrations/shopify/products?after=<cursor>&first=50
 */
shopify.get('/products', authMiddleware, async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const after = c.req.query('after');
    const first = Math.min(parseInt(c.req.query('first') || '50', 10) || 50, 250);

    const serviceClient = getSupabaseServiceClient();
    const { data: integration, error: fetchError } = await serviceClient
      .from('integrations')
      .select('id, auth_data')
      .eq('merchant_id', merchantId)
      .eq('provider', 'shopify')
      .eq('status', 'active')
      .single();

    if (fetchError || !integration) {
      return c.json({ error: 'Shopify integration not found or inactive' }, 404);
    }

    let shopDomain: string;
    let accessToken: string;
    try {
      ({ shop: shopDomain, accessToken } = await getShopifyAccessToken(integration));
    } catch (error) {
      if (error instanceof ShopifyReauthRequiredError) {
        return c.json({ error: 'Shopify needs to be reconnected', code: 'shopify_reauth_required' }, 409);
      }
      throw error;
    }

    const result = await fetchShopifyProducts(shopDomain, accessToken, first, after || undefined);
    return c.json({
      shopDomain,
      products: result.products,
      hasNextPage: result.hasNextPage,
      endCursor: result.endCursor,
    });
  } catch (error) {
    const err = error as Error & { code?: string };
    if (err.code === 'SHOPIFY_SCOPE_REQUIRED') {
      return c.json(
        {
          error: 'Shopify product access required',
          code: 'SHOPIFY_SCOPE_REQUIRED',
          message: 'Reconnect your Shopify store and accept product access to load products.',
        },
        403
      );
    }
    logger.error({ error }, 'Error fetching Shopify products');
    return c.json(
      {
        error: 'Internal server error',
        message: 'Failed to load Shopify products',
      },
      500
    );
  }
});

/**
 * Verify Shopify session token (no browser session conversion)
 * POST /api/integrations/shopify/verify-session
 * Verifies embedded tokens and can provision the merchant integration if needed.
 */
shopify.post('/verify-session', async (c) => {
  try {
    const body = (await c.req.json()) as { token: string; shop: string };
    const { token, shop } = body;

    if (!token || !shop) {
      return c.json({ error: 'Missing token or shop' }, 400);
    }

    // 1. Verify Session Token
    const verification = await verifyShopifySessionToken(token, shop);

    if (!verification.valid) {
      // A failed DB lookup is not a bad token: 503 so the shell retries instead
      // of treating the merchant as signed out.
      return c.json(
        {
          error: verification.error || 'Invalid session token',
        },
        verification.transient ? 503 : 401
      );
    }

    let merchantId = verification.merchantId;

    // 2. If new install (no merchantId), perform Token Exchange and Provisioning
    if (!merchantId) {
      console.log(`New install detected for shop: ${shop}. Performing Token Exchange...`);

      let tokenData;
      try {
        tokenData = await exchangeSessionToken(shop, token);
      } catch (exchangeError) {
        logger.error({ error: exchangeError, shop }, 'Token exchange failed');
        return c.json({ error: 'Failed to exchange token with Shopify' }, 500);
      }

      const serviceClient = getSupabaseServiceClient();

      // An inactive integration (uninstalled, then reinstalled) lands here too:
      // session verification only matches active rows. ensureShopifyInstall finds
      // it regardless of status and reactivates it instead of making a new one.
      try {
        const result = await ensureShopifyInstall(
          serviceClient,
          buildApiOwnedShopifyAuthData(shop, tokenData)
        );
        merchantId = result.merchantId;
        void recordFunnelEvent(merchantId, 'app_installed', { metadata: { source: 'session_token', shop } });
        if (result.created) {
          logger.info({ shop, merchantId }, 'Provisioned new merchant for Shopify shop');
        }
      } catch (provisionError) {
        if (provisionError instanceof ShopifyInstallError) {
          return c.json({ error: 'Failed to provision account' }, 500);
        }
        throw provisionError;
      }
    }

    return c.json({
      valid: true,
      merchantId,
    });
  } catch (error) {
    logger.error({ error }, 'Error verifying session token');
    return c.json({ error: 'Internal server error' }, 500);
  }
});

export default shopify;
