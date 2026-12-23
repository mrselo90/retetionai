import type { LoaderFunctionArgs } from 'react-router';

import { authenticateEmbeddedAdmin } from '../lib/embeddedAuth.server';
import { isBillingReady } from '../lib/billingStatus';
import { resolveProductDraftLimit, runAutoSetupIfDue } from '../lib/autoSetup.server';
import { getPlanSnapshotByDomain } from '../services/planService.server';
import { syncShopSubscriptionFromAdmin } from '../services/billingUsage.server';
import prisma from '../db.server';
import {
  fetchMerchantOverviewFromRequest,
  fetchWhatsAppConnection,
  syncActiveSubscriptionToPlatform,
  syncEndedSubscriptionToPlatform,
  syncShopInstall,
} from '../platform.server';
/**
 * For the setup checklist: whether connecting a WhatsApp number is available
 * yet, and whether this store has connected one. A failed call used to return
 * null, which dropped the step and could let setup read as complete (and say
 * customers get WhatsApp messages) with no number linked. Now it stays a step,
 * not done, marked `unknown` so the guide can say it could not be checked.
 */
async function loadSetupWhatsApp(request: Request) {
  try {
    const status = await fetchWhatsAppConnection(request);
    // status and lastError let the shell say why messages stopped (logged out,
    // temporarily banned, dropped) instead of one generic "not connected".
    return {
      enabled: status.available,
      connected: status.status === 'connected',
      status: status.status,
      lastError: status.lastError ?? null,
      everConnected: Boolean(status.connectedAt || status.phone),
    };
  } catch {
    return { enabled: true, connected: false, unknown: true };
  }
}

/** The product draft cap for the approved plan; null before a plan is approved or when it can't be read. */
/** This month's AI chats against the plan's allowance; null before a plan or on error. */
async function loadChatUsage(shop: string, billingApproved: boolean) {
  if (!billingApproved) return null;
  try {
    const plan = await getPlanSnapshotByDomain(shop);
    return { used: plan.chatsSentThisMonth, included: plan.includedChats };
  } catch {
    return null;
  }
}

async function loadProductDraftLimit(shop: string, billingApproved: boolean, planName: string | null) {
  if (!billingApproved) return null;
  try {
    return await resolveProductDraftLimit(shop, planName);
  } catch {
    return null;
  }
}

function buildPendingOverview(shop: string) {
  const merchantName = shop.replace('.myshopify.com', '');
  return {
    merchant: {
      id: `pending:${shop}`,
      name: merchantName,
      subscription_status: 'pending',
      subscription_plan: null,
      trial_ends_at: null,
    },
    shop,
    integration: {
      id: `pending:${shop}`,
      provider: 'shopify',
      status: 'pending',
    },
    subscription: {
      plan: null,
      status: 'pending',
      billingProvider: null,
      trialEndsAt: null,
    },
    metrics: {
      totalOrders: 0,
      activeUsers: 0,
      totalProducts: 0,
      responseRate: 0,
    },
    analytics: {
      avgSentiment: 0,
      returnRate: 0,
      preventedReturns: 0,
      totalConversations: 0,
      resolvedConversations: 0,
    },
    settings: {
      notificationPhone: null,
      personaSettings: {},
    },
    integrations: [],
    products: [],
    recentOrders: [],
  };
}

type BillingState = {
  hasActivePayment: boolean;
  appSubscriptions: Array<{ id: string; name: string; status: string }>;
};

/**
 * Shopify's answer on the plan, or null when Shopify's billing call fails.
 * A failure used to throw out of the loader and take the whole app down; the
 * callers fall back to the platform's own subscription status instead.
 */
async function checkBilling(
  billing: { check: (options: { isTest: boolean }) => Promise<BillingState> },
  shop: string
): Promise<BillingState | null> {
  try {
    return await billing.check({ isTest: true });
  } catch (error) {
    // Re-auth redirects and 401s carry Shopify's auth flow; keep them thrown.
    if (error instanceof Response && (error.status === 401 || (error.status >= 300 && error.status < 400))) {
      throw error;
    }
    console.error('[app-bootstrap] billing check failed, using platform status', {
      shop,
      error: error instanceof Response ? error.status : String(error),
    });
    return null;
  }
}

/**
 * The shell's own plan (Shop.planType, which sets chat and recipe allowances)
 * was only updated by the app_subscriptions/update webhook, so a missed one
 * left it on the old plan. When Shopify's active subscription differs from the
 * stored one, re-read it from the Admin API. Non-fatal.
 */
async function syncLocalPlanIfChanged(
  shop: string,
  admin: Parameters<typeof syncShopSubscriptionFromAdmin>[1],
  billingState: BillingState | null
) {
  if (!billingState) return;
  try {
    const active = billingState.appSubscriptions.find(
      (s) => String(s.status).toUpperCase() === 'ACTIVE'
    );
    const stored = await prisma.shop.findUnique({
      where: { shopDomain: shop },
      select: { subscriptionId: true },
    });
    const storedId = stored?.subscriptionId ?? null;
    const activeId = active?.id ?? null;
    if (storedId === activeId) return;
    await syncShopSubscriptionFromAdmin(shop, admin);
    console.info('[app-bootstrap] local plan re-synced from Shopify', { shop });
  } catch (error) {
    console.error('[app-bootstrap] local plan sync failed', { shop, error: String(error) });
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const requestUrl = new URL(request.url);
  const { admin, billing, session } = await authenticateEmbeddedAdmin(request);
  // Any active subscription counts. Plans are sold through Shopify Managed
  // Pricing, whose subscription names ("Growth", ...) never matched the
  // "growth-monthly" keys this filtered on, and development stores only get
  // test charges, which isTest:false dropped. Both made a paid plan read as
  // "No plan" right after approval. Real stores cannot hold test charges.
  // A Shopify billing error falls back to the platform's status (below).
  const billingState = await checkBilling(billing, session.shop);
  const hasActivePayment = billingState?.hasActivePayment ?? false;
  const appSubscriptions = billingState?.appSubscriptions ?? [];
  await syncLocalPlanIfChanged(session.shop, admin, billingState);

  try {
    let overview = await fetchMerchantOverviewFromRequest(request);

    // The reverse of the repair below: the plan ended in Shopify and the webhook
    // was missed, so the store kept its service without paying. Only on
    // Shopify's own answer, never when its billing call failed.
    if (billingState && !hasActivePayment && isBillingReady(overview.merchant.subscription_status)) {
      try {
        const { changed } = await syncEndedSubscriptionToPlatform(session.shop);
        if (changed) overview = await fetchMerchantOverviewFromRequest(request);
      } catch (syncError) {
        console.error('[app-bootstrap] ended subscription sync failed', {
          shop: session.shop,
          error: syncError instanceof Response ? syncError.status : String(syncError),
        });
      }
    }

    const shop = requestUrl.searchParams.get('shop') || overview.shop;
    const billingApproved =
      hasActivePayment || isBillingReady(overview.merchant.subscription_status);

    const activeSubscription = appSubscriptions.find(
      (s) => String(s.status).toUpperCase() === 'ACTIVE'
    );
    const activePlanName = activeSubscription?.name || overview.merchant.subscription_plan || null;

    // Shopify says the plan is paid but the API doesn't know: the
    // app_subscriptions/update webhook was missed, and the API's paid-plan gate
    // is blocking AI and messages. Repair it here. Non-fatal.
    if (activeSubscription?.id && !isBillingReady(overview.merchant.subscription_status)) {
      try {
        await syncActiveSubscriptionToPlatform(session.shop, activeSubscription.id);
        console.info('[app-bootstrap] synced active subscription to platform', { shop: session.shop });
      } catch (syncError) {
        console.error('[app-bootstrap] subscription sync failed', {
          shop: session.shop,
          error: syncError instanceof Response ? syncError.status : String(syncError),
        });
      }
    }

    // Once the plan is approved, Recete fills in the steps it can do itself.
    const autoSetupStarted = await runAutoSetupIfDue({
      request,
      shop: session.shop,
      overview,
      billingApproved,
      graphql: (query) => admin.graphql(query),
      planName: activePlanName,
    });
    if (autoSetupStarted) overview = await fetchMerchantOverviewFromRequest(request);

    return Response.json({
      merchantName: overview.merchant.name || shop.replace('.myshopify.com', ''),
      overview,
      shop,
      subscriptionStatus: billingApproved
        ? 'active'
        : overview.merchant.subscription_status || 'inactive',
      billingApproved,
      activePlanName,
      whatsapp: await loadSetupWhatsApp(request),
      productDraftLimit: await loadProductDraftLimit(session.shop, billingApproved, activePlanName),
      chatUsage: await loadChatUsage(session.shop, billingApproved),
      autoSetupStarted,
    });
  } catch (error) {
    // Attempt install-sync repair when the platform doesn't know about this shop yet.
    // 404 = merchant/integration not found; 403 = shop domain not in integrations table.
    if (
      error instanceof Response &&
      (error.status === 404 || error.status === 403) &&
      session.shop &&
      session.accessToken
    ) {
      try {
        await syncShopInstall({
          shop: session.shop,
          accessToken: session.accessToken,
          scope: session.scope ?? null,
          expires: session.expires ?? null,
        });

        const overview = await fetchMerchantOverviewFromRequest(request);
        const shop = requestUrl.searchParams.get('shop') || overview.shop;
        const billingApproved =
          hasActivePayment || isBillingReady(overview.merchant.subscription_status);
        const activeSubscription2 = appSubscriptions.find(
          (s) => String(s.status).toUpperCase() === 'ACTIVE'
        );
        const activePlanName2 =
          activeSubscription2?.name || overview.merchant.subscription_plan || null;

        return Response.json({
          merchantName: overview.merchant.name || shop.replace('.myshopify.com', ''),
          overview,
          shop,
          subscriptionStatus: billingApproved
            ? 'active'
            : overview.merchant.subscription_status || 'inactive',
          billingApproved,
          activePlanName: activePlanName2,
          whatsapp: await loadSetupWhatsApp(request),
          productDraftLimit: await loadProductDraftLimit(session.shop, billingApproved, activePlanName2),
        });
      } catch (repairError) {
        console.error('[app-bootstrap] install sync repair failed', repairError);
      }
    }

    // Fresh installs can hit a short timing window where embedded auth is valid
    // but merchant records are not fully bootstrapped in the platform API yet.
    if (error instanceof Response && (error.status === 403 || error.status === 404)) {
      const shop =
        requestUrl.searchParams.get('shop')?.trim() || session.shop || 'unknown.myshopify.com';
      const overview = buildPendingOverview(shop);
      const billingApproved = hasActivePayment;
      if (billingApproved) {
        overview.merchant.subscription_status = 'active';
        overview.subscription.status = 'active';
      }
      return Response.json(
        {
          pending: true,
          reason: 'merchant_bootstrap_pending',
          merchantName: overview.merchant.name,
          overview,
          shop,
          subscriptionStatus: billingApproved ? 'active' : 'pending',
          billingApproved,
          // The guide still needs the WhatsApp step while the store is provisioned.
          whatsapp: await loadSetupWhatsApp(request),
        },
        { status: 202 }
      );
    }
    // Uncaught, this is an anonymous 500 in the logs.
    console.error(
      '[app-bootstrap] failed',
      session.shop,
      error instanceof Response ? `HTTP ${error.status}` : error instanceof Error ? error.message : error
    );
    // Redirects and 401s carry Shopify's re-auth flow; they must stay thrown.
    if (error instanceof Response && (error.status === 401 || (error.status >= 300 && error.status < 400))) {
      throw error;
    }
    // Anything else (a platform outage) used to be rethrown into the app-wide
    // error boundary, replacing every page. The shell shows it inline with a retry.
    return Response.json(
      {
        bootstrapFailed: true,
        error: "Recete couldn't load your store data. This is usually temporary.",
      },
      { status: 503 }
    );
  }
};

export default function AppBootstrapRoute() {
  return null;
}
