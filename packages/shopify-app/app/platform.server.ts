import { getVerifiedShopDomain, normalizeShopDomain } from './lib/verifiedShop.server';
import { PlatformWebhookForwardError } from './lib/webhookForward';

function getRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

/** Default timeout for all platform API calls (30s). Override per-call for LLM-heavy paths. */
const PLATFORM_FETCH_TIMEOUT_MS = 30_000;

function platformSignal(ms = PLATFORM_FETCH_TIMEOUT_MS): AbortSignal {
  return AbortSignal.timeout(ms);
}

function parseJsonSafe(text: string) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

function jsonErrorResponse(status: number, payload: unknown) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * parseRequiredJson (below) throws a Response, not an Error, so callers doing
 * `err instanceof Error ? err.message : fallback` always hit the fallback and
 * never see the real backend error — that's exactly what hid the /api/test
 * 404 behind a generic "Failed to create test order" message. Route action
 * catch blocks should await this instead of checking `instanceof Error`.
 */
export async function extractPlatformErrorMessage(err: unknown, fallback: string): Promise<string> {
  if (err instanceof Response) {
    const body = await err.json().catch(() => null);
    const message =
      (typeof body?.message === 'string' && body.message) ||
      (typeof body?.error === 'string' && body.error) ||
      (typeof body?.raw === 'string' && body.raw);
    return message || `${fallback} (HTTP ${err.status})`;
  }
  return err instanceof Error ? err.message : fallback;
}

export interface Settled<T> {
  value: T;
  ok: boolean;
  error?: string;
}

/**
 * Loaders across this app were defaulting a platform call straight to an
 * empty/zeroed shape on any failure (`.catch(() => ({ ... }))`), which reads
 * identically to a merchant with a genuinely fresh, empty account. A platform
 * outage then rendered as "no integrations connected" / "no order activity"
 * for a fully-configured store, with nothing telling the merchant their real
 * data just failed to load. Wrap each call in this instead of a bare .catch()
 * so the route can render a "some data may be stale" notice when `ok` is
 * false, rather than presenting the fallback as if it were real.
 */
export async function settle<T>(promise: Promise<T>, fallback: T): Promise<Settled<T>> {
  try {
    const value = await promise;
    return { value, ok: true };
  } catch (err) {
    const error = await extractPlatformErrorMessage(err, 'Failed to load');
    return { value: fallback, ok: false, error };
  }
}

async function parseRequiredJson(response: Response, context: string) {
  const bodyText = await response.text();
  const parsed = parseJsonSafe(bodyText);

  if (!response.ok) {
    // Preserve upstream auth/not-found semantics for embedded data routes.
    throw jsonErrorResponse(
      response.status,
      parsed || {
        error: `${context} failed`,
      }
    );
  }

  return parsed;
}

export interface ShopifyMerchantOverview {
  merchant: {
    id: string;
    name: string;
    created_at?: string | null;
    subscription_plan?: string | null;
    subscription_status?: string | null;
    trial_ends_at?: string | null;
  };
  shop: string;
  integration: {
    id: string;
    provider: string;
    status: string;
    updated_at?: string | null;
  };
  subscription?: {
    plan?: string | null;
    status?: string | null;
    billingProvider?: string | null;
    trialEndsAt?: string | null;
  } | null;
  metrics: {
    totalOrders: number;
    activeUsers: number;
    totalProducts: number;
    responseRate: number;
  };
  analytics: {
    returnRate: number;
    preventedReturns: number;
    totalConversations: number;
    resolvedConversations: number;
    /** Conversations the store wrote first in: what responseRate is a share of. */
    contactedConversations?: number;
  };
  settings: {
    notificationPhone?: string | null;
    personaSettings?: {
      bot_name?: string;
      tone?: 'friendly' | 'professional' | 'casual' | 'formal';
      emoji?: boolean;
      ai_vision_enabled?: boolean;
      response_length?: 'short' | 'medium' | 'long';
      message_send_mode?: 'always' | 'all_products_required';
      whatsapp_sender_mode?: 'merchant_own' | 'corporate';
      whatsapp_welcome_template?: string;
      onboarding_settings_configured_at?: string;
      /** The welcome and check-in messages' language (workers.ts). */
      default_language?: string;
      /** When auto-setup ran (lib/autoSetup.server.ts). */
      auto_setup_at?: string;
      /** When auto-setup started the product drafts job. */
      auto_setup_products_at?: string;
      /** Last auto-setup attempt at the product drafts, to throttle retries. */
      auto_setup_products_tried_at?: string;
    };
  };
  integrations: Array<{
    id: string;
    provider: string;
    status: string;
    updated_at?: string | null;
  }>;
  products: Array<{
    id: string;
    name: string;
    external_id?: string | null;
    updated_at?: string | null;
    created_at?: string | null;
  }>;
  recentOrders: Array<{
    id: string;
    external_order_id?: string | null;
    status: string;
    created_at: string;
    delivery_date?: string | null;
  }>;
  /** Shopify product ids drafted in the pre-plan preview (older API builds omit it). */
  preview?: { draftKeys: string[] };
  /** Customers' data requests the merchant has not downloaded yet. */
  openDataRequests?: number;
}

export interface MerchantSettingsRecord {
  merchant: {
    id: string;
    name: string;
    notification_phone?: string | null;
    subscription_status?: string | null;
    subscription_plan?: string | null;
    trial_ends_at?: string | null;
    persona_settings?: {
      bot_name?: string;
      tone?: 'friendly' | 'professional' | 'casual' | 'formal';
      emoji?: boolean;
      ai_vision_enabled?: boolean;
      response_length?: 'short' | 'medium' | 'long';
      temperature?: number;
      message_send_mode?: 'always' | 'all_products_required';
      whatsapp_sender_mode?: 'merchant_own' | 'corporate';
      whatsapp_welcome_template?: string;
      onboarding_settings_configured_at?: string;
      /** The welcome and check-in messages' language (workers.ts). */
      default_language?: string;
      /** When auto-setup ran (lib/autoSetup.server.ts). */
      auto_setup_at?: string;
      /** When auto-setup started the product drafts job. */
      auto_setup_products_at?: string;
      /** Last auto-setup attempt at the product drafts, to throttle retries. */
      auto_setup_products_tried_at?: string;
    };
  };
}

export interface MultiLangRagSettings {
  shop_id: string;
  default_source_lang: string;
  enabled_langs: string[];
  multi_lang_rag_enabled: boolean;
}

export interface MultiLangSettingsUpdateResponse {
  settings: MultiLangRagSettings;
  backfillTriggered?: boolean;
  addedLangs?: string[];
  removedLangs?: string[];
}

export interface MerchantProduct {
  id: string;
  name: string;
  url: string;
  external_id?: string | null;
  raw_text?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  chunkCount?: number;
  knowledgeHealth?: {
    score: number;
    coverage: 'strong' | 'moderate' | 'weak';
    answerRisk: 'low' | 'medium' | 'high';
    missingReasonCodes: string[];
    metrics: {
      chunkCount: number;
      factFieldCount: number;
      hasEnrichedText: boolean;
      hasFacts: boolean;
      hasPreventionTips: boolean;
      hasRawText: boolean;
      usageInstructionLength: number;
    };
  } | null;
  languageHealth?: {
    sourceLanguage: string | null;
    requiredLanguages: string[];
    translatedLanguages: string[];
    readyLanguages: string[];
    missingLanguages: string[];
    pendingLanguages: string[];
    translationCoverage: number;
    answerCoverage: number;
    state: 'not_started' | 'pending' | 'ready';
  } | null;
  lifecycle?: {
    status: 'needs_setup' | 'needs_ai_answers' | 'ready';
    label: string;
    nextActionLabel: string;
    message: string;
  } | null;
}

export interface ProductFactsSnapshot {
  product_id: string;
  detected_language?: string | null;
  facts_json?: Record<string, unknown> | null;
  source_type?: string | null;
  source_url?: string | null;
}

export interface ProductStepOutcome {
  step: 'map_product' | 'collect_sources' | 'generate_ai_knowledge';
  status: 'not_started' | 'in_progress' | 'ready' | 'error';
  updatedAt?: string;
  delta?: Record<string, unknown>;
  error?: string | null;
}

export interface ProductActionApiResponse {
  message?: string;
  error?: string;
  details?: string;
  stepOutcome?: ProductStepOutcome;
  [key: string]: unknown;
}

export interface ShopifyCatalogProduct {
  id: string;
  title: string;
  handle: string;
  status: string;
  descriptionHtml?: string;
  productType?: string;
  vendor?: string;
  tags?: string[];
  featuredImageUrl?: string;
  variants?: Array<{
    id: string;
    title: string;
    price: string;
    sku?: string | null;
  }>;
}

export interface MerchantProductInstruction {
  product_id: string;
  product_name?: string;
  external_id?: string;
  usage_instructions: string;
  recipe_summary?: string | null;
  video_url?: string | null;
  prevention_tips?: string | null;
}

export interface MerchantAddon {
  key: string;
  name: string;
  description: string;
  priceMonthly: number;
  status: string;
  planAllowed: boolean;
  activatedAt?: string | null;
}

export interface MerchantGuardrail {
  id: string;
  name: string;
  description?: string;
  apply_to: 'user_message' | 'ai_response' | 'both';
  match_type: 'keywords' | 'phrase';
  value: string[] | string;
  action: 'block' | 'escalate';
  suggested_response?: string;
}

export interface SystemGuardrail {
  id: string;
  name: string;
  description: string;
  apply_to: 'user_message' | 'ai_response' | 'both';
  action: 'block' | 'escalate';
  editable: false;
}

export interface MerchantConversation {
  id: string;
  userId?: string;
  orderId?: string | null;
  userName?: string;
  phone?: string;
  messageCount: number;
  lastMessageAt?: string | null;
  status?: string;
  conversationStatus?: 'ai' | 'human' | 'resolved';
  sentiment?: 'positive' | 'neutral' | 'negative';
}

export interface MerchantConversationDetail {
  conversation: {
    id: string;
    userId: string;
    orderId?: string | null;
    userName: string;
    phone: string;
    history: Array<{
      role: 'user' | 'assistant' | 'merchant';
      content: string;
      timestamp: string;
    }>;
    status: string;
    conversationStatus: 'ai' | 'human' | 'resolved';
    assignedTo?: string | null;
    escalatedAt?: string | null;
    createdAt: string;
    updatedAt: string;
    order?: {
      id: string;
      externalOrderId: string;
      status: string;
      deliveryDate?: string | null;
    } | null;
    returnPreventionAttempt?: {
      id: string;
      outcome: 'pending' | 'prevented' | 'returned' | 'escalated';
      triggerMessage: string;
      createdAt: string;
    } | null;
  };
}

export interface MerchantCustomer {
  id: string;
  name: string;
  phone: string;
  consent?: string;
  segment?: string;
  churnProbability?: number;
  orderCount: number;
  conversationCount: number;
  createdAt?: string | null;
}

function extractBearerToken(request: Request): string | null {
  const headerAuth = request.headers.get('Authorization')?.trim();
  if (headerAuth) return headerAuth;

  const url = new URL(request.url);
  const idToken = url.searchParams.get('id_token')?.trim();
  if (idToken) return `Bearer ${idToken}`;

  return null;
}

function buildPlatformAuthHeaders(
  request: Request,
  initHeaders?: ConstructorParameters<typeof Headers>[0]
) {
  const authorization = extractBearerToken(request);
  if (!authorization) {
    throw jsonErrorResponse(401, {
      error: 'Missing Shopify session token in Authorization header',
    });
  }

  if (!authorization.startsWith('Bearer ')) {
    throw jsonErrorResponse(401, {
      error: 'Malformed Authorization header',
    });
  }

  const headers = new Headers(initHeaders || {});
  headers.set('Authorization', authorization);
  console.info('[platform-auth]', {
    path: new URL(request.url).pathname,
    hasAuthorization: true,
  });
  return headers;
}

function buildPlatformMerchantHeaders(
  request: Request,
  initHeaders?: ConstructorParameters<typeof Headers>[0]
) {
  const headers = new Headers(initHeaders || {});
  const internalSecret =
    process.env.INTERNAL_SERVICE_SECRET?.trim() ||
    process.env.PLATFORM_INTERNAL_SECRET?.trim() ||
    '';

  // Tenant identity must come from the verified session only. The `?shop=`
  // parameter is caller-controlled: trusting it let any authenticated merchant
  // read and write another shop's data through the internal-secret path.
  const verifiedShop = getVerifiedShopDomain(request);
  const requestedShop = normalizeShopDomain(new URL(request.url).searchParams.get('shop'));

  if (verifiedShop && requestedShop && requestedShop !== verifiedShop) {
    console.warn('[platform-auth] shop mismatch rejected', {
      path: new URL(request.url).pathname,
      verifiedShop,
      requestedShop,
    });
    throw jsonErrorResponse(403, {
      error: 'Shop mismatch between session and request',
    });
  }

  if (verifiedShop && internalSecret) {
    headers.set('X-Internal-Secret', internalSecret);
    headers.set('X-Internal-Shop-Domain', verifiedShop);
    return headers;
  }

  // No verified shop means the caller never authenticated. Fall back to
  // forwarding the bearer token so the platform API performs its own checks.
  return buildPlatformAuthHeaders(request, initHeaders);
}

export async function syncShopInstall(session: {
  shop: string;
  accessToken?: string;
  scope?: string | null;
  // Expiring offline token: lets the API cache it until then and come back to
  // /internal/offline-token for a refreshed one instead of using a dead token.
  expires?: Date | null;
}) {
  if (!session.accessToken) {
    throw new Error(`Missing offline access token for shop ${session.shop}`);
  }

  const response = await fetch(
    `${getRequiredEnv('PLATFORM_API_URL').replace(/\/$/, '')}/api/integrations/shopify/install-sync`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Accept either name: requiring only PLATFORM_INTERNAL_SECRET here made
        // installs hard-fail on deployments that set INTERNAL_SERVICE_SECRET,
        // because this runs inside the afterAuth hook.
        'X-Internal-Secret':
          process.env.PLATFORM_INTERNAL_SECRET?.trim() || getRequiredEnv('INTERNAL_SERVICE_SECRET'),
      },
      body: JSON.stringify({
        shop: session.shop,
        accessToken: session.accessToken,
        scope: session.scope ?? null,
        expires: session.expires ? session.expires.toISOString() : null,
      }),
      signal: platformSignal(),
    }
  );

  return parseRequiredJson(response, 'Platform install sync');
}

/**
 * Tell the API that Shopify reports an active subscription for this shop.
 * The app_subscriptions/update webhook normally does this; this is the repair
 * for when it was missed. Only ever marks the merchant active.
 */
export async function syncActiveSubscriptionToPlatform(shop: string, subscriptionId: string) {
  return syncSubscription({ shop, subscriptionId });
}

/** Shopify has no active subscription for the shop; `changed`: the platform still thought so. */
export async function syncEndedSubscriptionToPlatform(shop: string) {
  return (await syncSubscription({ shop, inactive: true })) as { changed?: boolean };
}

async function syncSubscription(body: { shop: string; subscriptionId?: string; inactive?: boolean }) {
  const response = await fetch(
    `${getRequiredEnv('PLATFORM_API_URL').replace(/\/$/, '')}/api/integrations/shopify/subscription-sync`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Secret':
          process.env.PLATFORM_INTERNAL_SECRET?.trim() || getRequiredEnv('INTERNAL_SERVICE_SECRET'),
      },
      body: JSON.stringify(body),
      signal: platformSignal(),
    }
  );

  return parseRequiredJson(response, 'Platform subscription sync');
}

export async function forwardWebhookToPlatform(request: Request, path: string) {
  const rawBody = await request.clone().text();
  const headers = new Headers({
    'Content-Type': request.headers.get('content-type') || 'application/json',
  });

  for (const name of [
    'x-shopify-hmac-sha256',
    'x-shopify-shop-domain',
    'x-shopify-topic',
    'x-shopify-api-version',
    'x-shopify-webhook-id',
    'x-shopify-triggered-at',
  ]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const response = await fetch(`${getRequiredEnv('PLATFORM_API_URL').replace(/\/$/, '')}${path}`, {
    method: 'POST',
    headers,
    body: rawBody,
    signal: platformSignal(),
  });

  if (!response.ok) {
    const bodyText = await response.text();
    throw new PlatformWebhookForwardError(response.status, bodyText);
  }

  return response;
}

async function internalMerchantRequest(request: Request, path: string, init?: RequestInit) {
  const baseUrl = getRequiredEnv('PLATFORM_API_URL').replace(/\/$/, '');
  const headers = buildPlatformMerchantHeaders(request, init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers,
      signal: platformSignal(),
    });
  } catch (err) {
    console.error(
      `[platform] Connection to API failed for ${path}:`,
      err instanceof Error ? err.message : err
    );
    throw jsonErrorResponse(502, {
      error: `Platform API unreachable`,
      detail: `Could not connect to ${baseUrl}${path}`,
      cause: err instanceof Error ? err.message : String(err),
    });
  }

  return parseRequiredJson(response, `Platform request ${path}`);
}

export async function fetchMerchantOverviewFromRequest(request: Request) {
  const baseUrl = getRequiredEnv('PLATFORM_API_URL').replace(/\/$/, '');
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/integrations/shopify/merchant-overview`, {
      headers: buildPlatformMerchantHeaders(request),
      signal: platformSignal(),
    });
  } catch (err) {
    console.error(
      `[platform] Connection to API failed for merchant-overview:`,
      err instanceof Error ? err.message : err
    );
    throw jsonErrorResponse(502, {
      error: `Platform API unreachable`,
      detail: `Could not connect to ${baseUrl}/api/integrations/shopify/merchant-overview`,
      cause: err instanceof Error ? err.message : String(err),
    });
  }

  return (await parseRequiredJson(
    response,
    'Platform merchant overview'
  )) as ShopifyMerchantOverview;
}

export async function fetchMerchantProducts(request: Request) {
  const productsPayload = (await internalMerchantRequest(request, '/api/products')) as {
    products: MerchantProduct[];
  };

  const products = productsPayload.products || [];
  if (products.length === 0) return { products: [] as MerchantProduct[] };

  const chunkPayload = (await internalMerchantRequest(request, '/api/products/chunks/batch', {
    method: 'POST',
    body: JSON.stringify({ productIds: products.map((product) => product.id) }),
  })) as {
    chunkCounts: Array<{ productId: string; chunkCount: number }>;
  };

  const chunkMap = new Map(
    (chunkPayload.chunkCounts || []).map((entry) => [entry.productId, entry.chunkCount])
  );

  return {
    products: products.map((product) => ({
      ...product,
      chunkCount: chunkMap.get(product.id) ?? 0,
    })),
  };
}

export async function fetchMerchantSettings(request: Request) {
  return (await internalMerchantRequest(request, '/api/merchants/me')) as MerchantSettingsRecord;
}

/** The built-in welcome per language, for the welcome step's preview. */
export interface WelcomePreview {
  builtIn: Record<string, string>;
  aiNote: Record<string, string>;
  sampleProducts: string[];
}

export async function fetchWelcomePreview(request: Request) {
  return (await internalMerchantRequest(request, '/api/merchants/me/welcome-preview')) as WelcomePreview;
}

export async function updateMerchantSettings(
  request: Request,
  payload: {
    notification_phone?: string | null;
    persona_settings?: MerchantSettingsRecord['merchant']['persona_settings'];
  }
) {
  return internalMerchantRequest(request, '/api/merchants/me', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function fetchMerchantMultiLangSettings(request: Request) {
  return (await internalMerchantRequest(request, '/api/merchants/me/multi-lang-rag-settings')) as {
    settings: MultiLangRagSettings;
  };
}

export async function updateMerchantMultiLangSettings(
  request: Request,
  payload: Partial<MultiLangRagSettings>
) {
  return internalMerchantRequest(request, '/api/merchants/me/multi-lang-rag-settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  }) as Promise<MultiLangSettingsUpdateResponse>;
}

export async function createMerchantProduct(
  request: Request,
  input: { name: string; url: string; external_id?: string; raw_text?: string }
) {
  return internalMerchantRequest(request, '/api/products', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function scrapeMerchantProduct(request: Request, productId: string) {
  return internalMerchantRequest(request, `/api/products/${productId}/scrape`, {
    method: 'POST',
  }) as Promise<ProductActionApiResponse>;
}

export async function scrapeMerchantProductAsync(request: Request, productId: string) {
  return internalMerchantRequest(request, `/api/products/${productId}/scrape-async`, {
    method: 'POST',
  }) as Promise<ProductActionApiResponse>;
}

export async function enrichMerchantProductFromUrl(
  request: Request,
  productId: string,
  sourceUrl: string
) {
  return internalMerchantRequest(request, `/api/products/${productId}/enrich-from-url`, {
    method: 'POST',
    body: JSON.stringify({ source_url: sourceUrl }),
  }) as Promise<ProductActionApiResponse>;
}

export async function prepareMerchantProductKnowledge(
  request: Request,
  productId: string,
  sourceUrl?: string
) {
  return internalMerchantRequest(request, `/api/products/${productId}/prepare-knowledge`, {
    method: 'POST',
    body: JSON.stringify(sourceUrl ? { source_url: sourceUrl } : {}),
  }) as Promise<{
    message?: string;
    stepOutcomes?: ProductStepOutcome[];
  }>;
}

export async function generateMerchantProductEmbeddings(request: Request, productId: string) {
  return internalMerchantRequest(request, `/api/products/${productId}/generate-embeddings`, {
    method: 'POST',
  }) as Promise<ProductActionApiResponse>;
}

export async function previewMerchantProductAnswer(
  request: Request,
  productId: string,
  question: string
) {
  return internalMerchantRequest(request, '/api/answer', {
    method: 'POST',
    body: JSON.stringify({ question, product_ids: [productId] }),
  }) as Promise<{
    answer?: string;
    error?: string;
    details?: string;
  }>;
}

export async function deleteMerchantProduct(request: Request, productId: string) {
  return internalMerchantRequest(request, `/api/products/${productId}`, {
    method: 'DELETE',
  });
}

export async function resetMerchantProductKnowledge(request: Request, productId: string) {
  return internalMerchantRequest(request, `/api/products/${productId}/knowledge`, {
    method: 'DELETE',
  });
}

export async function fetchShopifyCatalog(
  request: Request,
  input?: { first?: number; after?: string }
) {
  const query = new URLSearchParams();
  query.set('first', String(input?.first || 24));
  if (input?.after) query.set('after', input.after);

  return (await internalMerchantRequest(
    request,
    `/api/integrations/shopify/products?${query.toString()}`
  )) as {
    products: ShopifyCatalogProduct[];
    shopDomain: string;
    hasNextPage: boolean;
    endCursor?: string | null;
  };
}

export async function fetchMerchantProductInstructions(request: Request) {
  return (await internalMerchantRequest(request, '/api/products/instructions/list')) as {
    instructions: MerchantProductInstruction[];
  };
}

export async function fetchMerchantProductFacts(request: Request, productIds: string[]) {
  if (!Array.isArray(productIds) || productIds.length === 0) {
    return { facts: [] as ProductFactsSnapshot[] };
  }
  // POST in chunks: a few hundred ids in a GET URL broke the products page.
  const FACTS_CHUNK = 200;
  const chunks: string[][] = [];
  for (let i = 0; i < productIds.length; i += FACTS_CHUNK) {
    chunks.push(productIds.slice(i, i + FACTS_CHUNK));
  }
  const results = await Promise.all(
    chunks.map(
      (chunk) =>
        internalMerchantRequest(request, '/api/products/facts', {
          method: 'POST',
          body: JSON.stringify({ product_ids: chunk }),
        }) as Promise<{ facts: ProductFactsSnapshot[] }>
    )
  );
  return { facts: results.flatMap((result) => result.facts || []) };
}

export async function fetchMerchantMappingData(request: Request) {
  return (await internalMerchantRequest(request, '/api/products/mapping-index')) as {
    localProducts: Array<{
      id: string;
      external_id?: string | null;
    }>;
    instructions: MerchantProductInstruction[];
    localProductCount: number;
  };
}

export async function updateMerchantProductInstruction(
  request: Request,
  productId: string,
  payload: {
    usage_instructions: string;
    recipe_summary?: string;
    video_url?: string;
    prevention_tips?: string;
  }
) {
  return internalMerchantRequest(request, `/api/products/${productId}/instruction`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export type ProductInstructionDraft = {
  key: string;
  usage_instructions: string;
  prevention_tips: string;
  recipe_summary: string;
};

/** AI-drafted customer guidance from each product's title and description (max 10). */
export async function draftMerchantProductInstructions(
  request: Request,
  products: Array<{
    key: string;
    title: string;
    description?: string;
    productType?: string;
    vendor?: string;
  }>
) {
  return (await internalMerchantRequest(request, '/api/products/instructions/draft', {
    method: 'POST',
    body: JSON.stringify({ products }),
  })) as { drafts: ProductInstructionDraft[] };
}

export async function fetchMerchantGuardrails(request: Request) {
  return (await internalMerchantRequest(request, '/api/merchants/me/guardrails')) as {
    system_guardrails: SystemGuardrail[];
    custom_guardrails: MerchantGuardrail[];
  };
}

/** Adds or removes one rule; every other rule stays as stored. */
export async function changeMerchantGuardrail(
  request: Request,
  change: { add: MerchantGuardrail } | { remove: string }
) {
  return internalMerchantRequest(request, '/api/merchants/me/guardrails', {
    method: 'PATCH',
    body: JSON.stringify(change),
  });
}

export async function fetchMerchantAddons(request: Request) {
  return (await internalMerchantRequest(request, '/api/billing/addons')) as {
    addons: MerchantAddon[];
  };
}

// Add-ons are not sold yet. The old subscribe/cancel helpers created a second
// Shopify app subscription next to the Managed Pricing plan, with an approval
// that returned outside the admin and was never confirmed; the API now refuses
// those routes (409).

export interface CustomerDataExport {
  id: string;
  status: string;
  requested_at: string;
}

/** Customers' data requests passed on by Shopify (customers/data_request). */
export async function fetchCustomerDataExports(request: Request) {
  const { exports } = (await internalMerchantRequest(request, '/api/gdpr/exports')) as {
    exports: CustomerDataExport[];
  };
  return exports;
}

export async function downloadCustomerDataExport(request: Request, id: string) {
  const { export: file } = (await internalMerchantRequest(
    request,
    `/api/gdpr/exports/${encodeURIComponent(id)}`
  )) as { export: { payload: unknown } };
  return file.payload;
}

export async function deleteMerchantDataFromAdminPanel(shopDomain: string) {
  const baseUrl = getRequiredEnv('PLATFORM_API_URL').replace(/\/$/, '');
  const internalSecret =
    process.env.INTERNAL_SERVICE_SECRET?.trim() ||
    process.env.PLATFORM_INTERNAL_SECRET?.trim() ||
    '';
  if (!internalSecret) {
    throw new Error('INTERNAL_SERVICE_SECRET is not configured');
  }
  const shop = shopDomain.includes('.myshopify.com') ? shopDomain : `${shopDomain}.myshopify.com`;

  const response = await fetch(`${baseUrl}/api/merchants/me/data-reset`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      'X-Internal-Secret': internalSecret,
      'X-Internal-Shop-Domain': shop,
    },
    body: JSON.stringify({ confirm: true }),
    signal: platformSignal(),
  });

  return (await parseRequiredJson(response, 'Merchant data reset')) as {
    ok?: boolean;
    message?: string;
  };
}

/**
 * Trigger a simulated order flow (created + delivered) via the test events API.
 * Used by the setup wizard's "Run a test order" optional step so merchants can
 * verify the full WhatsApp post-purchase flow without touching Shopify Admin.
 */
export async function triggerTestOrderFlow(
  request: Request,
  phone: string,
  products: Array<{ name: string; external_id?: string | null }>
): Promise<{ success: boolean; externalOrderId: string }> {
  const externalOrderId = `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const items = products.map((p) => ({
    name: p.name,
    ...(p.external_id ? { external_product_id: p.external_id } : {}),
  }));

  await internalMerchantRequest(request, '/api/test/events', {
    method: 'POST',
    body: JSON.stringify({
      event_type: 'order_created',
      external_order_id: externalOrderId,
      customer_phone: phone,
      products: items,
    }),
  });

  const delivered = (await internalMerchantRequest(request, '/api/test/events', {
    method: 'POST',
    body: JSON.stringify({
      event_type: 'order_delivered',
      external_order_id: externalOrderId,
      customer_phone: phone,
      // Without a delivery date the API records the order and sends nothing.
      delivery_date: new Date().toISOString(),
      products: items,
    }),
  })) as { result?: { welcomeScheduled?: boolean } };

  return { success: delivered.result?.welcomeScheduled === true, externalOrderId };
}

export async function fetchMerchantConversations(
  request: Request,
  input?: { page?: number; limit?: number }
) {
  const query = new URLSearchParams();
  if (input?.page) query.set('page', String(input.page));
  if (input?.limit) query.set('limit', String(input.limit));
  const suffix = query.toString() ? `?${query.toString()}` : '';
  return (await internalMerchantRequest(request, `/api/conversations${suffix}`)) as {
    conversations: MerchantConversation[];
    /** Older API builds omit these; treat them as optional. */
    total?: number;
    page?: number;
    limit?: number;
  };
}

/** Mirrors MerchantImpact in packages/api/src/lib/merchantImpact.ts. */
export interface MerchantImpact {
  days: number;
  since: string;
  replies: {
    customerMessages: number;
    answeredByAi: number;
    fallbacks: number;
    byTeam: number;
    delivered: number;
    read: number;
  };
  handoffs: number;
  postPurchase: { sent: number; byType: Record<string, number> };
  returns: { requests: number; handedToTeam: number; laterReturned: number };
  consent: { optIns: number; optOuts: number };
  reorders: { repeatBuyers: number; afterMessage: number };
}

export async function fetchMerchantImpact(request: Request, days: number) {
  const payload = (await internalMerchantRequest(
    request,
    `/api/analytics/impact?days=${days}`
  )) as { impact: MerchantImpact };
  return payload.impact;
}

export async function fetchMerchantConversationDetail(request: Request, conversationId: string) {
  return (await internalMerchantRequest(
    request,
    `/api/conversations/${conversationId}`
  )) as MerchantConversationDetail;
}

export async function sendMerchantConversationReply(
  request: Request,
  conversationId: string,
  text: string
) {
  return internalMerchantRequest(request, `/api/conversations/${conversationId}/reply`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
}

export async function updateMerchantConversationStatus(
  request: Request,
  conversationId: string,
  status: 'ai' | 'human' | 'resolved'
) {
  return internalMerchantRequest(request, `/api/conversations/${conversationId}/status`, {
    method: 'PUT',
    body: JSON.stringify({ status }),
  });
}

export async function fetchMerchantCustomers(
  request: Request,
  input?: { page?: number; limit?: number; segment?: string; search?: string }
) {
  const query = new URLSearchParams();
  query.set('page', String(input?.page || 1));
  query.set('limit', String(input?.limit || 20));
  if (input?.segment && input.segment !== 'all') query.set('segment', input.segment);
  if (input?.search) query.set('search', input.search);

  return (await internalMerchantRequest(request, `/api/customers?${query.toString()}`)) as {
    customers: MerchantCustomer[];
    total: number;
    page: number;
    limit: number;
  };
}

// ---------------------------------------------------------------------------
// WhatsApp (the store's own number, linked by QR through packages/wa-worker)
// ---------------------------------------------------------------------------

export type WhatsAppConnectionStatus = {
  available: boolean;
  status: 'disconnected' | 'connecting' | 'qr' | 'connected' | 'logged_out';
  phone: string | null;
  qr: string | null;
  lastError: string | null;
  connectedAt: string | null;
};

export async function fetchWhatsAppConnection(request: Request) {
  return (await internalMerchantRequest(
    request,
    '/api/integrations/whatsapp/status'
  )) as WhatsAppConnectionStatus;
}

export async function connectWhatsApp(request: Request) {
  return (await internalMerchantRequest(request, '/api/integrations/whatsapp/connect', {
    method: 'POST',
  })) as WhatsAppConnectionStatus;
}

export async function disconnectWhatsApp(request: Request) {
  return (await internalMerchantRequest(request, '/api/integrations/whatsapp/disconnect', {
    method: 'POST',
  })) as WhatsAppConnectionStatus;
}

// ---------------------------------------------------------------------------
// Pre-plan preview (packages/api/src/routes/preview.ts)
// ---------------------------------------------------------------------------

export interface PreviewUsage {
  draftsUsed: number;
  draftsLimit: number;
  draftsLeft: number;
  questionsUsed: number;
  questionsLimit: number;
  questionsLeft: number;
}

export interface PreviewDraftedProduct {
  /** Recete product id. */
  productId: string;
  /** Shopify product id. */
  key: string;
  name: string;
  usage_instructions: string;
  recipe_summary: string | null;
  prevention_tips: string | null;
  /** The message this product's buyer gets after delivery. */
  message: string;
}

export interface PreviewState {
  usage: PreviewUsage;
  draftKeys: string[];
  language: string;
  drafts: PreviewDraftedProduct[];
  /** The welcome for an order of all the drafted products. */
  welcome: string | null;
  testMessages: { sentToday: number; perDay: number };
}

export async function fetchPreviewState(request: Request) {
  return (await internalMerchantRequest(request, '/api/preview')) as PreviewState;
}

export async function draftPreviewProducts(
  request: Request,
  products: Array<{ key: string; title: string; description?: string; productType?: string; vendor?: string }>
) {
  return (await internalMerchantRequest(request, '/api/preview/drafts', {
    method: 'POST',
    body: JSON.stringify({ products }),
  })) as { drafts: ProductInstructionDraft[]; usage: PreviewUsage };
}

export async function askPreviewQuestion(request: Request, productId: string, question: string) {
  return (await internalMerchantRequest(request, '/api/preview/answer', {
    method: 'POST',
    body: JSON.stringify({ product_id: productId, question }),
  })) as { answer: string; usage: PreviewUsage };
}

/** The welcome message for one product, to the store's own linked WhatsApp number. */
export async function sendOwnerTestMessage(request: Request, productId?: string | null) {
  return (await internalMerchantRequest(request, '/api/preview/test-message', {
    method: 'POST',
    body: JSON.stringify(productId ? { product_id: productId } : {}),
  })) as { ok: boolean; productName: string | null; sentToday: number; perDay: number };
}
