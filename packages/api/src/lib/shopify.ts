/**
 * Shopify API utilities
 * OAuth flow and API client helpers
 */

import crypto from 'crypto';
import {
  type ShopifyTokenResponse,
  ShopifyProduct,
  ShopifyProductVariant,
  fetchShopifyProductByHandle as sharedFetchByHandle,
  SHOPIFY_FETCH_TIMEOUT_MS,
  shopifyAdminGraphqlUrl,
} from '@recete/shared';
import { safeEqual } from './safeCompare.js';

/** Throttled (429) product-list calls are retried this many times, then fail. */
const SHOPIFY_429_MAX_RETRIES = 3;

const SHOPIFY_API_KEY = process.env.SHOPIFY_API_KEY;
const SHOPIFY_API_SECRET = process.env.SHOPIFY_API_SECRET;
const API_URL = process.env.API_URL || 'http://localhost:3001';

if (!SHOPIFY_API_KEY || !SHOPIFY_API_SECRET) {
  console.warn('Warning: SHOPIFY_API_KEY and SHOPIFY_API_SECRET not set');
}

/**
 * Generate Shopify OAuth authorization URL
 */
export function getShopifyAuthUrl(shop: string, scopes: string[], state: string): string {
  if (!SHOPIFY_API_KEY) {
    throw new Error('SHOPIFY_API_KEY is not configured');
  }

  const FRONTEND_URL =
    process.env.FRONTEND_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
  const redirectUri = `${FRONTEND_URL}/api/integrations/shopify/oauth/callback`;
  const scope = scopes.join(',');

  const params = new URLSearchParams({
    client_id: SHOPIFY_API_KEY,
    scope,
    redirect_uri: redirectUri,
    state,
  });

  return `https://${shop}/admin/oauth/authorize?${params.toString()}`;
}

/**
 * Verify Shopify OAuth HMAC
 */
export function verifyShopifyHmac(query: Record<string, string>): boolean {
  if (!SHOPIFY_API_SECRET) {
    throw new Error('SHOPIFY_API_SECRET is not configured');
  }

  const { hmac, ...params } = query;
  if (!hmac) {
    return false;
  }

  // Sort parameters and create message
  const sortedParams = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');

  // Calculate HMAC
  const calculatedHmac = crypto
    .createHmac('sha256', SHOPIFY_API_SECRET)
    .update(sortedParams)
    .digest('hex');

  return safeEqual(hmac, calculatedHmac);
}

/**
 * Exchange authorization code for access token
 */
export async function exchangeCodeForToken(
  shop: string,
  code: string
): Promise<ShopifyTokenResponse> {
  if (!SHOPIFY_API_KEY || !SHOPIFY_API_SECRET) {
    throw new Error('Shopify API credentials not configured');
  }

  const response = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: SHOPIFY_API_KEY,
      client_secret: SHOPIFY_API_SECRET,
      code,
      // Expiring offline token + refresh token; public apps must use these for
      // GraphQL Admin API calls from 2027-01-01. Stored as an API-owned chain.
      expiring: '1',
    }),
    signal: AbortSignal.timeout(SHOPIFY_FETCH_TIMEOUT_MS),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to exchange code for token: ${error}`);
  }

  // Never log `data`: it is the shop's offline access token.
  const data = await response.json();
  return data as ShopifyTokenResponse;
}

/**
 * Exchange session token for access token (Token Exchange)
 */
export async function exchangeSessionToken(
  shop: string,
  sessionToken: string
): Promise<ShopifyTokenResponse> {
  if (!SHOPIFY_API_KEY || !SHOPIFY_API_SECRET) {
    throw new Error('Shopify API credentials not configured');
  }

  // Token Exchange endpoint
  // https://{shop}.myshopify.com/admin/oauth/access_token
  const response = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      client_id: SHOPIFY_API_KEY,
      client_secret: SHOPIFY_API_SECRET,
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token: sessionToken,
      subject_token_type: 'urn:ietf:params:oauth:token-type:id_token',
      requested_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token',
      expiring: '1',
    }),
    signal: AbortSignal.timeout(SHOPIFY_FETCH_TIMEOUT_MS),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to exchange session token: ${error}`);
  }

  const data = await response.json();
  console.log('Shopify Session Token Exchange Successful');
  return data as ShopifyTokenResponse;
}

export interface ShopifyLiveProductQuote {
  id: string;
  title: string;
  status: string;
  variants: Array<{
    id: string;
    title: string;
    price: string;
    sku: string | null;
    inventoryQuantity: number | null;
  }>;
}

/**
 * Fetch products from Shopify Admin GraphQL API (with 429 retry)
 * Includes description, type, vendor, tags, image, variants for AI bot context
 */
export async function fetchShopifyProducts(
  shop: string,
  accessToken: string,
  first: number = 50,
  after?: string
): Promise<{ products: ShopifyProduct[]; hasNextPage: boolean; endCursor?: string }> {
  const url = shopifyAdminGraphqlUrl(shop);

  const query = `
    query getProducts($first: Int!, $after: String) {
      products(first: $first, after: $after, query: "status:active") {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            id
            title
            handle
            status
            descriptionHtml
            productType
            vendor
            tags
            featuredImage { url }
            variants(first: 5) {
              edges {
                node {
                  id
                  title
                  price
                  sku
                }
              }
            }
          }
        }
      }
    }
  `;
  const variables = { first, after: after || null };

  const doFetch = async (attempt = 0): Promise<Response> => {
    try {
      console.log(`Fetching products from Shopify: ${url}`);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Access-Token': accessToken,
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(SHOPIFY_FETCH_TIMEOUT_MS),
      });

      // Retry throttling a few times with backoff; an uncapped retry could
      // loop for as long as the shop stays throttled. After that the 429 is
      // reported like any other error below.
      if (res.status === 429 && attempt < SHOPIFY_429_MAX_RETRIES) {
        const retryAfterSec = Number.parseFloat(res.headers.get('Retry-After') ?? '');
        const delay =
          Number.isFinite(retryAfterSec) && retryAfterSec >= 0
            ? Math.min(retryAfterSec * 1000, 30_000)
            : 2000 * 2 ** attempt;
        console.log(`Rate limited, retrying after ${delay}ms (attempt ${attempt + 1})`);
        await res.body?.cancel().catch(() => undefined);
        await new Promise((r) => setTimeout(r, delay));
        return doFetch(attempt + 1);
      }
      return res;
    } catch (error) {
      console.error('Fetch error:', error);
      throw new Error(
        `Network error fetching from Shopify: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  const res = await doFetch();
  const rawText = await res.text();

  if (!res.ok) {
    const isPermissionError =
      res.status === 403 || /access denied|read_products|required access/i.test(rawText);
    const err = new Error(rawText || `Shopify API error: ${res.status}`);
    if (isPermissionError) {
      (err as Error & { code?: string }).code = 'SHOPIFY_SCOPE_REQUIRED';
    }
    throw err;
  }

  let json: any;
  try {
    json = JSON.parse(rawText) as any;
  } catch {
    throw new Error(`Shopify GraphQL error: invalid JSON`);
  }

  const data = json?.data?.products;
  const gqlError = json?.errors?.[0];
  if (!data) {
    const msg = gqlError?.message || 'Invalid GraphQL response';
    const isPermissionError = /access denied|read_products|required access/i.test(msg);
    const err = new Error(msg);
    if (isPermissionError) {
      (err as Error & { code?: string }).code = 'SHOPIFY_SCOPE_REQUIRED';
    }
    throw err;
  }

  const products: ShopifyProduct[] = (data.edges || []).map((e: any) => {
    const n = e.node;
    const variantEdges = n.variants?.edges ?? [];
    const variants: ShopifyProductVariant[] = variantEdges.slice(0, 5).map((ve: any) => {
      const v = ve.node;
      return {
        id: v.id?.replace('gid://shopify/ProductVariant/', '') || v.id,
        title: v.title || '',
        price: v.price || '',
        sku: v.sku ?? null,
      };
    });
    return {
      id: n.id?.replace('gid://shopify/Product/', '') || n.id,
      title: n.title || '',
      handle: n.handle || '',
      status: n.status || '',
      descriptionHtml: n.descriptionHtml ?? undefined,
      productType: n.productType ?? undefined,
      vendor: n.vendor ?? undefined,
      tags: Array.isArray(n.tags) ? n.tags : undefined,
      featuredImageUrl: n.featuredImage?.url ?? undefined,
      variants: variants.length > 0 ? variants : undefined,
    };
  });

  return {
    products,
    hasNextPage: data.pageInfo?.hasNextPage ?? false,
    endCursor: data.pageInfo?.endCursor,
  };
}

/**
 * Fetch a single product from Shopify by handle
 */
export const fetchShopifyProductByHandle = sharedFetchByHandle;

/**
 * Fetch live product quotes (price/stock) by Shopify product IDs
 * Uses Admin GraphQL nodes query to avoid scanning all products.
 */
export async function fetchShopifyLiveProductQuotes(
  shop: string,
  accessToken: string,
  productIds: string[]
): Promise<ShopifyLiveProductQuote[]> {
  const url = shopifyAdminGraphqlUrl(shop);
  const gids = [...new Set(productIds.map((id) => String(id).trim()).filter(Boolean))].map((id) =>
    id.startsWith('gid://') ? id : `gid://shopify/Product/${id}`
  );
  if (!gids.length) return [];

  const query = `
    query getProductQuotes($ids: [ID!]!) {
      nodes(ids: $ids) {
        ... on Product {
          id
          title
          status
          variants(first: 10) {
            edges {
              node {
                id
                title
                price
                sku
                inventoryQuantity
              }
            }
          }
        }
      }
    }
  `;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': accessToken,
    },
    body: JSON.stringify({ query, variables: { ids: gids } }),
    signal: AbortSignal.timeout(SHOPIFY_FETCH_TIMEOUT_MS),
  });

  const raw = await res.text();
  if (!res.ok) {
    throw new Error(`Shopify GraphQL quote fetch failed: ${raw || res.status}`);
  }
  let json: any;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error('Shopify GraphQL quote fetch invalid JSON');
  }
  if (json?.errors?.length) {
    throw new Error(json.errors[0]?.message || 'Shopify GraphQL quote fetch error');
  }
  const nodes = Array.isArray(json?.data?.nodes) ? json.data.nodes : [];
  return nodes
    .filter((n: any) => n && n.id)
    .map((n: any) => ({
      id: String(n.id).replace('gid://shopify/Product/', ''),
      title: n.title || '',
      status: n.status || '',
      variants: Array.isArray(n.variants?.edges)
        ? n.variants.edges.map((ve: any) => {
            const v = ve?.node || {};
            return {
              id: String(v.id || '').replace('gid://shopify/ProductVariant/', ''),
              title: v.title || '',
              price: v.price || '',
              sku: v.sku ?? null,
              inventoryQuantity:
                typeof v.inventoryQuantity === 'number' ? v.inventoryQuantity : null,
            };
          })
        : [],
    }));
}
