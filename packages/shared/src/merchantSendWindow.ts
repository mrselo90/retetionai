/**
 * The send window (sendWindow.ts) in a store's own timezone.
 *
 * Shopify knows every store's IANA timezone, so it is read from there and kept
 * in Redis: no setting for the merchant to fill in, and no column to migrate.
 */
import { logger } from './logger.js';
import { getRedisCommandClient } from './redis.js';
import { DEFAULT_SEND_WINDOW, type SendWindow } from './sendWindow.js';
import { shopifyAdminGraphqlUrl } from './shopify.js';
import { getShopifyAccessToken } from './shopifyToken.js';
import { getSupabaseServiceClient } from './supabase.js';

/** Stores rarely move; a week-old answer is read again from Shopify. */
const REFRESH_AFTER_MS = 7 * 24 * 60 * 60_000;
/** An old answer still beats the default when Shopify can't be asked. */
const KEEP_SECONDS = 180 * 24 * 60 * 60;

const keyFor = (merchantId: string) => `store-timezone:${merchantId}`;

function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

async function readCached(merchantId: string): Promise<{ timeZone: string; at: number } | null> {
  try {
    const raw = await getRedisCommandClient().get(keyFor(merchantId));
    const cached = raw ? (JSON.parse(raw) as { timeZone?: unknown; at?: unknown }) : null;
    return cached && isTimeZone(cached.timeZone) ? { timeZone: cached.timeZone, at: Number(cached.at) || 0 } : null;
  } catch {
    return null;
  }
}

async function fetchFromShopify(merchantId: string): Promise<string | null> {
  const { data: integration, error } = await getSupabaseServiceClient()
    .from('integrations')
    .select('id, auth_data')
    .eq('merchant_id', merchantId)
    .eq('provider', 'shopify')
    .eq('status', 'active')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!integration) return null;

  const { shop, accessToken } = await getShopifyAccessToken(integration);
  const response = await fetch(shopifyAdminGraphqlUrl(shop), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
    body: JSON.stringify({ query: 'query StoreTimezone { shop { ianaTimezone } }' }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Shopify GraphQL ${response.status}`);
  const body = (await response.json()) as { data?: { shop?: { ianaTimezone?: string } } };
  const timeZone = body.data?.shop?.ianaTimezone;
  return isTimeZone(timeZone) ? timeZone : null;
}

/** Never throws: without an answer it is the last known timezone, then the default window. */
export async function sendWindowForMerchant(merchantId: string, now = Date.now()): Promise<SendWindow> {
  const cached = await readCached(merchantId);
  if (cached && now - cached.at < REFRESH_AFTER_MS) {
    return { ...DEFAULT_SEND_WINDOW, timeZone: cached.timeZone };
  }

  let timeZone: string | null = null;
  try {
    timeZone = await fetchFromShopify(merchantId);
  } catch (error) {
    logger.warn(
      { merchantId, error: error instanceof Error ? error.message : String(error) },
      'Could not read the store timezone from Shopify'
    );
  }
  if (timeZone) {
    await getRedisCommandClient()
      .set(keyFor(merchantId), JSON.stringify({ timeZone, at: now }), 'EX', KEEP_SECONDS)
      .catch(() => undefined);
  }
  return { ...DEFAULT_SEND_WINDOW, timeZone: timeZone ?? cached?.timeZone ?? DEFAULT_SEND_WINDOW.timeZone };
}
