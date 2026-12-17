/**
 * The setup steps Recete can do by itself, run once when the plan is approved.
 *
 * Setup used to be four steps; two of them only needed the merchant to press
 * a button and wait: "Draft all with AI" for the products, and a welcome
 * message form whose fields could be filled from the store. Now the merchant
 * picks a plan and links WhatsApp, and while they link it Recete:
 *
 *   - drafts and prepares instructions for the first products (the same
 *     background job as "Draft all with AI"), when no product is set up yet;
 *   - saves the store's name as the bot name and a language from the store's
 *     country, when the welcome message step was never saved. The welcome
 *     template stays empty: the built-in message lists the ordered products'
 *     usage notes, in that language.
 *
 * Both are left alone when the merchant did them already. It starts after the
 * plan approval, not at install, so a store that never pays costs no AI drafts.
 *
 * persona_settings.auto_setup_at records the first run; the welcome message
 * step is one-shot. The product step is retried: a store with no products in
 * Shopify at approval time (or a failed job start) would otherwise never get
 * drafts. It is done once a draft job started (auto_setup_products_at) and
 * tried at most every PRODUCT_RETRY_MS (auto_setup_products_tried_at).
 */
import {
  fetchMerchantMultiLangSettings,
  updateMerchantSettings,
  type ShopifyMerchantOverview,
} from '../platform.server';
import { getPlanSnapshotByDomain } from '../services/planService.server';
import { PLAN_DEFINITIONS } from '../services/planDefinitions';
import { startBulkDraft } from './bulkDraft.server';
import { fetchFullShopifyCatalog } from './productCatalog.server';
import { BULK_DRAFT_LIMIT } from './productWorkspace';
import { persistMessagingSetup } from './persistMessagingSetup';
import { productsBeyondPreview } from './preview';

type AdminGraphql = (query: string) => Promise<Response>;

const LANGUAGE_BY_COUNTRY: Record<string, string> = {
  TR: 'tr',
  HU: 'hu',
  DE: 'de',
  AT: 'de',
  CH: 'de',
  LI: 'de',
  GR: 'el',
  CY: 'el',
};

/** The welcome message language for a store's country; English elsewhere. */
export function languageForCountry(countryCode: string | null | undefined): string {
  return LANGUAGE_BY_COUNTRY[String(countryCode || '').toUpperCase()] || 'en';
}

export interface AutoSetupPlan {
  messaging: boolean;
  products: boolean;
}

/** How often a store whose product step has not started yet is tried again. */
export const PRODUCT_RETRY_MS = 10 * 60_000;

/** What auto-setup should do for this store, or null when it has nothing to do. */
export function planAutoSetup(
  overview: ShopifyMerchantOverview,
  billingApproved: boolean,
  now: number = Date.now()
): AutoSetupPlan | null {
  const persona = overview.settings?.personaSettings || {};
  if (!billingApproved) return null;
  const messagingSaved = Boolean(
    persona.onboarding_settings_configured_at?.trim() ||
      persona.bot_name?.trim() ||
      persona.whatsapp_welcome_template?.trim() ||
      overview.settings?.notificationPhone?.trim()
  );
  // One-shot: the first run (auto_setup_at) settles the welcome step, whatever happened.
  const messaging = !persona.auto_setup_at && !messagingSaved;

  // Products drafted in the pre-plan preview are a sample, not a set-up catalog.
  const productCount = productsBeyondPreview(
    Math.max(overview.metrics?.totalProducts || 0, overview.products?.length || 0),
    overview.preview?.draftKeys
  );
  const lastTry = Date.parse(persona.auto_setup_products_tried_at || '');
  const products =
    productCount === 0 &&
    !persona.auto_setup_products_at &&
    !(Number.isFinite(lastTry) && now - lastTry < PRODUCT_RETRY_MS);

  if (!messaging && !products) {
    // The first run still records itself, so the welcome step never runs later.
    return persona.auto_setup_at ? null : { messaging: false, products: false };
  }
  return { messaging, products };
}

/** Products auto-setup drafts: the bulk draft cap, or the plan's recipe limit when lower. */
export function productDraftLimit(recipeLimit: number | null | undefined): number {
  if (recipeLimit === null || recipeLimit === undefined) return BULK_DRAFT_LIMIT;
  return Math.max(0, Math.min(BULK_DRAFT_LIMIT, recipeLimit));
}

/** The recipe limit of a plan by its Shopify subscription name ("Growth", ...), if it names one. */
function recipeLimitForPlanName(planName: string | null | undefined): number | null | undefined {
  const name = String(planName || '').toLowerCase();
  const match = Object.values(PLAN_DEFINITIONS).find((plan) =>
    name.includes(plan.planType.toLowerCase())
  );
  return match ? match.recipeLimit : undefined;
}

/**
 * The product draft cap for this store's plan. The approved subscription's name
 * comes first: the stored plan (planService) only changes when Shopify's
 * subscription webhook arrives, which can be after the first bootstrap load,
 * and it defaults to Starter.
 */
export async function resolveProductDraftLimit(shop: string, planName?: string | null): Promise<number> {
  const byName = recipeLimitForPlanName(planName);
  if (byName !== undefined) return productDraftLimit(byName);
  return productDraftLimit((await getPlanSnapshotByDomain(shop)).recipeLimit);
}

async function readShop(graphql: AdminGraphql) {
  try {
    const response = await graphql(`#graphql
      query AutoSetupShop {
        shop {
          name
          billingAddress {
            countryCodeV2
          }
        }
      }`);
    const body = (await response.json()) as {
      data?: { shop?: { name?: string; billingAddress?: { countryCodeV2?: string | null } | null } };
    };
    return {
      name: body.data?.shop?.name?.trim() || '',
      country: body.data?.shop?.billingAddress?.countryCodeV2 || null,
    };
  } catch {
    return { name: '', country: null };
  }
}

// One run per store per process: the shell loads bootstrap on every navigation
// and focus, and the first run can still be going when the next load comes.
const inFlight = new Set<string>();

/**
 * Starts the product drafts. True only when a draft job actually started (or
 * one was already running); false when the store has no products yet or the
 * start failed, so a later load tries again.
 */
async function startProductDrafts(input: {
  request: Request;
  shop: string;
  planName?: string | null;
  /** Shopify products drafted in the pre-plan preview: saved already, not drafted again. */
  previewKeys?: string[];
}): Promise<boolean> {
  try {
    const limit = await resolveProductDraftLimit(input.shop, input.planName);
    if (limit <= 0) return false;
    const previewKeys = new Set(input.previewKeys || []);
    // Capped fetch: productCatalog keeps it out of the full-catalog cache. The
    // preview's products count toward the plan's cap.
    const catalog = await fetchFullShopifyCatalog(input.request, { maxProducts: limit });
    const ids = catalog.products
      .slice(0, limit)
      .map((product) => product.id)
      .filter((id) => !previewKeys.has(id))
      .slice(0, Math.max(0, limit - previewKeys.size));
    // Everything in reach was drafted in the preview: nothing left to start.
    if (!ids.length) return previewKeys.size > 0 && catalog.products.length > 0;
    const result = await startBulkDraft({ request: input.request, shopDomain: input.shop, shopifyProductIds: ids });
    if (!result.ok) console.warn('[auto-setup] product drafts not started', result.error);
    return result.ok;
  } catch (error) {
    console.warn('[auto-setup] product drafts failed', error instanceof Error ? error.message : error);
    return false;
  }
}

/**
 * Runs auto-setup when it is due. Returns true when it started something, so
 * the caller can reload the overview. Never throws.
 */
export async function runAutoSetupIfDue(input: {
  request: Request;
  shop: string;
  overview: ShopifyMerchantOverview;
  billingApproved: boolean;
  graphql: AdminGraphql;
  /** The approved Shopify subscription's name, for the plan's product limit. */
  planName?: string | null;
}): Promise<boolean> {
  const plan = planAutoSetup(input.overview, input.billingApproved);
  if (!plan || inFlight.has(input.shop)) return false;
  inFlight.add(input.shop);
  try {
    const firstRun = !input.overview.settings?.personaSettings?.auto_setup_at;
    const now = new Date().toISOString();
    // Recorded first: a failure below must not retry on every page load. The
    // welcome step never runs again; the product step waits PRODUCT_RETRY_MS.
    await updateMerchantSettings(input.request, {
      persona_settings: {
        ...(firstRun ? { auto_setup_at: now } : {}),
        ...(plan.products ? { auto_setup_products_tried_at: now } : {}),
      },
    });

    if (plan.messaging) {
      const shop = await readShop(input.graphql);
      const language = languageForCountry(shop.country);
      let enabledLangs: string[] | null = null;
      try {
        const current = (await fetchMerchantMultiLangSettings(input.request)).settings?.enabled_langs || [];
        enabledLangs = [language, ...current.filter((lang) => lang !== language)];
      } catch {
        // Leave the reply languages as they are; the welcome language is saved anyway.
      }
      await persistMessagingSetup(input.request, input.shop, {
        botName: shop.name || input.overview.merchant.name || null,
        defaultLanguage: language,
        enabledLangs,
      }).catch((error: unknown) => {
        console.warn('[auto-setup] welcome message defaults failed', error instanceof Error ? error.message : error);
      });
    }

    let productsStarted = false;
    if (plan.products) {
      productsStarted = await startProductDrafts({
        request: input.request,
        shop: input.shop,
        planName: input.planName,
        previewKeys: input.overview.preview?.draftKeys,
      });
      if (productsStarted) {
        await updateMerchantSettings(input.request, {
          persona_settings: { auto_setup_products_at: new Date().toISOString() },
        }).catch((error: unknown) => {
          // The next try finds the running job (startBulkDraft returns it), so no double drafting.
          console.warn('[auto-setup] could not record the product drafts', error instanceof Error ? error.message : error);
        });
      }
    }
    return firstRun || productsStarted;
  } catch (error) {
    console.warn('[auto-setup] failed', error instanceof Error ? error.message : error);
    return false;
  } finally {
    inFlight.delete(input.shop);
  }
}
