/**
 * Whether the customer still has the order, asked from Shopify right before a
 * scheduled message about it goes out.
 *
 * No webhook tells us about refunds and returns, so an order the customer had
 * sent back still got its day-3 and day-14 check-ins. Asking at send time needs
 * no extra webhook (and no new app version), and a missed one can't hide a refund.
 */
import { logger } from './logger.js';
import { shopifyAdminGraphqlUrl } from './shopify.js';
import { getShopifyAccessToken } from './shopifyToken.js';
import { getSupabaseServiceClient } from './supabase.js';

export type OrderReturnState = 'order_cancelled' | 'order_returned' | 'return_open';

export interface ShopifyOrderReturnNode {
  name: string;
  cancelledAt: string | null;
  displayFinancialStatus: string | null;
  returnStatus: string | null;
  /** Units left after returns, refunds, edits and cancellations. */
  currentSubtotalLineItemsQuantity: number;
}

// Validated against Admin GraphQL 2026-10; needs read_orders.
const ORDER_RETURN_QUERY = `query OrderReturnState($query: String!) {
  orders(first: 1, query: $query) {
    nodes {
      name
      cancelledAt
      displayFinancialStatus
      returnStatus
      currentSubtotalLineItemsQuantity
    }
  }
}`;

const OPEN_RETURN = new Set(['RETURN_REQUESTED', 'IN_PROGRESS', 'INSPECTION_COMPLETE']);

/**
 * A partial refund (a discount afterwards, one item of several) leaves the
 * customer with something to use, so it stops nothing. An open return only
 * holds back the message at hand: it may be declined, or cover one item.
 */
export function returnStateOf(order: ShopifyOrderReturnNode): OrderReturnState | null {
  if (order.cancelledAt) return 'order_cancelled';
  if (order.displayFinancialStatus === 'REFUNDED' || order.currentSubtotalLineItemsQuantity === 0) {
    return 'order_returned';
  }
  return OPEN_RETURN.has(String(order.returnStatus)) ? 'return_open' : null;
}

/**
 * Never throws: without an answer the message goes out as before, since most
 * orders are not returned and Shopify may be unreachable for long.
 */
export async function shopifyOrderReturnState(
  merchantId: string,
  orderName: string
): Promise<OrderReturnState | null> {
  try {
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
      body: JSON.stringify({
        query: ORDER_RETURN_QUERY,
        variables: { query: `name:${JSON.stringify(orderName)}` },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Shopify GraphQL ${response.status}`);
    const body = (await response.json()) as {
      data?: { orders?: { nodes?: ShopifyOrderReturnNode[] } };
      errors?: Array<{ message: string }>;
    };
    if (body.errors?.length) throw new Error(body.errors[0].message);
    // Search is fuzzy; only the exact order counts.
    const order = body.data?.orders?.nodes?.find((node) => node.name === orderName);
    return order ? returnStateOf(order) : null;
  } catch (error) {
    logger.warn(
      { merchantId, error: error instanceof Error ? error.message : String(error) },
      'Could not check the order for a refund in Shopify'
    );
    return null;
  }
}
