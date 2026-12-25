/**
 * Authentication middleware for Hono
 * Validates merchant authentication via JWT / Shopify session token / internal secret
 */

import { Context, Next } from 'hono';
import { findShopifyIntegration } from '../lib/shopifyIntegrationLookup.js';
import { matchesAnySecret } from '../lib/safeCompare.js';
import { getSupabaseServiceClient, logger } from '@recete/shared';

export interface AuthContext {
  merchantId: string;
  authMethod: 'jwt' | 'shopify' | 'internal';
}

/**
 * Extract token from Authorization header
 */
function extractToken(c: Context): string | null {
  const authHeader = c.req.header('Authorization');
  if (authHeader) {
    if (authHeader.startsWith('Bearer ')) {
      return authHeader.substring(7);
    }
    return authHeader;
  }

  return null;
}

/**
 * Authenticate via JWT (Supabase Auth).
 * For OAuth (e.g. Google) users: create merchant if missing (first-time social login).
 */
async function authenticateJWT(token: string): Promise<string | null> {
  try {
    const supabase = getSupabaseServiceClient();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser(token);

    if (error || !user) {
      if (error) {
        logger.warn({ message: error.message }, 'JWT Verification failed');
      }
      return null;
    }

    const { data: merchant, error: fetchError } = await supabase
      .from('merchants')
      .select('id')
      .eq('id', user.id)
      .maybeSingle();

    if (fetchError) {
      logger.error({ message: fetchError.message }, 'Merchant lookup error');
      return null;
    }

    // First-time OAuth user: create merchant so they can use the app
    if (!merchant) {
      const name =
        (user.user_metadata?.full_name as string) ||
        (user.user_metadata?.name as string) ||
        (user.email ?? 'Merchant');

      logger.info({ userId: user.id, name }, 'Creating merchant record for user');

      const { data: inserted, error: insertError } = await supabase
        .from('merchants')
        .insert({
          id: user.id,
          name: typeof name === 'string' ? name.slice(0, 255) : 'Merchant',
        })
        .select('id')
        .single();

      if (insertError) {
        logger.error({ message: insertError.message }, 'Failed to create merchant record');
        return null;
      }

      return inserted?.id ?? null;
    }

    return merchant.id;
  } catch (err) {
    logger.error({ err }, 'JWT Authentication exception');
    return null;
  }
}

/**
 * Authenticate via Shopify Session Token
 */
async function authenticateShopifyToken(token: string): Promise<string | null> {
  // Quick check: Shopify tokens are JWTs usually starting with ey...
  // We rely on verifyShopifySessionToken to do the heavy lifting
  // We need to import verifyShopifySessionToken dynamically or move it to shared to avoid circular deps?
  // Actually verifyShopifySessionToken is in lib/shopifySession.ts which is fine to import.

  // Note: We need a 'shop' to verify the token fully (signature depends on secret, but shop claim check is good).
  // verifyShopifySessionToken takes (token, shop).
  // But we don't have 'shop' in the request params here easily (it might be in header?).
  // Actually, we can decode the token unverified first to get the dest (shop), then verify.

  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
    if (!payload.dest || !payload.dest.startsWith('https://')) return null;

    const shop = payload.dest.replace('https://', '');

    // Import dynamically to ensure no circular deps issues if any
    const { verifyShopifySessionToken } = await import('../lib/shopifySession.js');

    const verification = await verifyShopifySessionToken(token, shop);
    if (!verification.valid) return null;

    // If we have a merchantId, return it
    if (verification.merchantId) return verification.merchantId;

    // If valid but no merchant exists yet, the token is still not enough for
    // general API access until provisioning/install sync has created the
    // merchant integration record.
    return null;
  } catch (e) {
    return null;
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Internal product routes (worker -> API) */
const INTERNAL_PRODUCT_PATHS: Array<string | RegExp> = [
  '/api/products',
  /^\/api\/products\/[^/]+$/,
  '/api/products/enrich',
  /^\/api\/products\/[^/]+\/scrape$/,
  /^\/api\/products\/[^/]+\/enrich-from-url$/,
  /^\/api\/products\/[^/]+\/prepare-knowledge$/,
  '/api/products/scrape-batch',
  '/api/products/generate-embeddings-batch',
  /^\/api\/products\/[^/]+\/generate-embeddings$/,
  '/api/products/chunks/batch',
  /^\/api\/products\/[^/]+\/chunks$/,
  // Async sibling of .../scrape above. Not currently called by the shell
  // (scrapeMerchantProductAsync in platform.server.ts is unused), but would
  // 401 immediately if wired up without this.
  /^\/api\/products\/[^/]+\/scrape-async$/,
];

/** Internal WhatsApp processing routes (worker -> API) */
const INTERNAL_WHATSAPP_PATHS: Array<string | RegExp> = [
  /^\/api\/whatsapp\/inbound-events\/[^/]+\/process$/,
];

/** Internal merchant settings routes (shopify shell -> API) */
const INTERNAL_MERCHANT_PATHS: Array<string | RegExp> = [
  '/api/integrations/shopify/merchant-overview',
  '/api/merchants/me',
  '/api/merchants/me/data-reset',
  '/api/merchants/me/multi-lang-rag-settings',
  '/api/merchants/me/guardrails',
  '/api/merchants/me/bot-info',
  // The welcome step's preview in the Shopify app.
  '/api/merchants/me/welcome-preview',
  /^\/api\/gdpr\/jobs\/[^/]+\/process$/,
  // Customers' data requests on the Shopify app's Settings page.
  '/api/gdpr/exports',
  /^\/api\/gdpr\/exports\/[^/]+$/,
  '/api/conversations',
  /^\/api\/conversations\/[^/]+$/,
  /^\/api\/conversations\/[^/]+\/reply$/,
  /^\/api\/conversations\/[^/]+\/status$/,
  '/api/customers',
  '/api/products/instructions/list',
  // "Write it for me" / "Draft all with AI" on the Shopify app's Products page.
  '/api/products/instructions/draft',
  /^\/api\/products\/[^/]+\/instruction$/,
  // Merchant-initiated from the Shopify app's product detail panel. Both were
  // unreachable before: the shell drops the bearer token on the internal path,
  // so any route missing from this allowlist answered 401 every time.
  // Deliberately here rather than in INTERNAL_PRODUCT_PATHS so internalCall
  // stays false and requireActiveSubscription still gates them — /api/answer
  // spends LLM tokens.
  /^\/api\/products\/[^/]+\/knowledge$/,
  '/api/answer',
  '/api/integrations/shopify/products',
  '/api/billing/addons',
  /^\/api\/billing\/addons\/[^/]+\/subscribe$/,
  /^\/api\/billing\/addons\/[^/]+\/cancel$/,
  // Onboarding's "Run a test order" step (triggerTestOrderFlow), same
  // shell-drops-the-bearer-token situation as the routes above.
  '/api/test/events',
  // Linking the store's WhatsApp number by QR from the Shopify app's
  // Integrations page (whatsappConnection.ts).
  '/api/integrations/whatsapp/status',
  '/api/integrations/whatsapp/connect',
  '/api/integrations/whatsapp/disconnect',
  // The Impact section on the Shopify app's Dashboard.
  '/api/analytics/impact',
  // The home page's pre-plan preview (routes/preview.ts). Merchant paths, so
  // internalCall stays false; the routes meter themselves (migration 056).
  '/api/preview',
  '/api/preview/drafts',
  '/api/preview/answer',
  '/api/preview/test-message',
];

function isInternalProductPath(path: string): boolean {
  return INTERNAL_PRODUCT_PATHS.some((pattern) =>
    typeof pattern === 'string' ? path === pattern : pattern.test(path)
  );
}

function isInternalWhatsAppPath(path: string): boolean {
  return INTERNAL_WHATSAPP_PATHS.some((pattern) =>
    typeof pattern === 'string' ? path === pattern : pattern.test(path)
  );
}

function isInternalMerchantPath(path: string): boolean {
  return INTERNAL_MERCHANT_PATHS.some((pattern) =>
    typeof pattern === 'string' ? path === pattern : pattern.test(path)
  );
}

async function authenticateInternalSecret(c: Context): Promise<{
  ok: boolean;
  merchantId?: string;
  error?: string;
  internalCall?: boolean;
  status?: 403 | 500;
} | null> {
  const path = c.req.path;
  const isProduct = isInternalProductPath(path);
  const isWhatsAppInternal = isInternalWhatsAppPath(path);
  const isMerchantInternal = isInternalMerchantPath(path);
  if (!isProduct && !isWhatsAppInternal && !isMerchantInternal) return null;

  const expectedSecrets = [
    process.env.INTERNAL_SERVICE_SECRET?.trim(),
    process.env.PLATFORM_INTERNAL_SECRET?.trim(),
  ].filter(isNonEmptyString);
  const providedSecret = c.req.header('X-Internal-Secret')?.trim() || '';
  const merchantIdHeaderRaw = c.req.header('X-Internal-Merchant-Id');
  const merchantIdHeader = merchantIdHeaderRaw?.trim() || '';
  const shopDomainHeaderRaw = c.req.header('X-Internal-Shop-Domain');
  const shopDomainHeader = shopDomainHeaderRaw?.trim() || '';
  let resolvedMerchantId = merchantIdHeader;

  if (expectedSecrets.length === 0) {
    return {
      ok: false,
      status: 500,
      error: 'Internal auth is not configured',
    };
  }

  if (!matchesAnySecret(providedSecret, expectedSecrets)) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Invalid internal secret',
    };
  }

  try {
    const supabase = getSupabaseServiceClient();

    if (!resolvedMerchantId && shopDomainHeader) {
      const { integration, error: integrationLookupError } = await findShopifyIntegration(
        supabase,
        shopDomainHeader
      );

      // A failed lookup used to fall through to the 403 below. The shell reads a
      // 403 as "not provisioned" and runs its bootstrap repair, which called
      // install-sync, which — before the fix there — made another merchant. Say
      // what actually happened instead: a 500 is retried, not repaired.
      if (integrationLookupError) {
        return {
          ok: false,
          status: 500,
          error: 'Internal merchant validation failed',
        };
      }

      if (integration?.merchant_id) {
        resolvedMerchantId = integration.merchant_id;
      }
    }

    if (!resolvedMerchantId) {
      return {
        ok: false,
        status: 403,
        error: isMerchantInternal
          ? 'Forbidden: Missing internal merchant context'
          : 'Forbidden: Missing X-Internal-Merchant-Id for internal product route',
      };
    }

    const { data: merchant, error: lookupError } = await supabase
      .from('merchants')
      .select('id')
      .eq('id', resolvedMerchantId)
      .maybeSingle();

    if (lookupError || !merchant) {
      return {
        ok: false,
        status: 403,
        error: 'Forbidden: Invalid internal merchant ID',
      };
    }
  } catch {
    // DB lookup failed — fail closed
    return {
      ok: false,
      status: 500,
      error: 'Internal merchant validation failed',
    };
  }

  return {
    ok: true,
    merchantId: resolvedMerchantId || undefined,
    internalCall: isProduct,
  };
}

function setAuthenticatedUser(c: Context, user: AuthContext) {
  c.set('merchantId', user.merchantId);
  c.set('authMethod', user.authMethod);
  c.set('user', user);
}

/**
 * Auth middleware
 * Supports JWT (Supabase Auth), Shopify Session Token, and internal-secret authentication.
 * Allows internal-secret auth for worker-only routes (product processing, whatsapp inbound processing).
 */
export async function authMiddleware(c: Context, next: Next) {
  const token = extractToken(c);

  // Prefer end-user auth (JWT / Shopify session token) over internal-secret auth.
  // This prevents stale/injected X-Internal-Secret headers from breaking browser requests.
  if (token) {
    let merchantId: string | null = null;
    let authMethod: 'jwt' | 'shopify' = 'jwt';

    merchantId = await authenticateJWT(token);

    if (!merchantId) {
      merchantId = await authenticateShopifyToken(token);
      authMethod = 'shopify';
    }

    if (isNonEmptyString(merchantId)) {
      logger.info(
        {
          path: c.req.path,
          authMethod,
          hasAuthorization: true,
        },
        '[api-auth]'
      );
      setAuthenticatedUser(c, { merchantId, authMethod });
      return await next();
    }
  }

  const internal = await authenticateInternalSecret(c);
  if (internal) {
    if (!internal.ok) {
      return c.json(
        { error: internal.error || 'Forbidden: Internal auth failed' },
        internal.status || 403
      );
    }
    if (internal.internalCall) c.set('internalCall', true);
    if (!isNonEmptyString(internal.merchantId)) {
      return c.json({ error: 'Forbidden: Missing internal merchant context' }, 403);
    }
    setAuthenticatedUser(c, { merchantId: internal.merchantId, authMethod: 'internal' });
    return await next();
  }

  if (!token) {
    logger.warn(
      {
        path: c.req.path,
        authMethod: 'missing',
        hasAuthorization: false,
      },
      '[api-auth]'
    );
    return c.json({ error: 'Unauthorized: Missing authentication' }, 401);
  }
  logger.warn(
    {
      path: c.req.path,
      authMethod: 'invalid',
      hasAuthorization: true,
    },
    '[api-auth]'
  );
  return c.json({ error: 'Unauthorized: Invalid token' }, 401);
}

/**
 * Optional auth middleware (doesn't fail if no auth provided)
 * Useful for public endpoints that can optionally use auth
 */
export async function optionalAuthMiddleware(c: Context, next: Next) {
  const internal = await authenticateInternalSecret(c);
  if (internal && !internal.ok) {
    return c.json(
      { error: internal.error || 'Forbidden: Internal auth failed' },
      internal.status || 403
    );
  }
  if (internal?.ok) {
    if (internal.internalCall) c.set('internalCall', true);
    if (!isNonEmptyString(internal.merchantId)) {
      return c.json({ error: 'Forbidden: Missing internal merchant context' }, 403);
    }
    setAuthenticatedUser(c, { merchantId: internal.merchantId, authMethod: 'internal' });
    return next();
  }

  const token = extractToken(c);

  if (token) {
    let merchantId: string | null = null;
    let authMethod: 'jwt' | 'shopify' = 'jwt';

    merchantId = await authenticateJWT(token);

    if (!merchantId) {
      merchantId = await authenticateShopifyToken(token);
      authMethod = 'shopify';
    }

    if (isNonEmptyString(merchantId)) {
      logger.info(
        {
          path: c.req.path,
          authMethod,
          hasAuthorization: true,
        },
        '[api-auth]'
      );
      setAuthenticatedUser(c, { merchantId, authMethod });
    }
  }

  return await next();
}
