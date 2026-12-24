import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./supabase.js', () => {
  const query: Record<string, unknown> = {};
  for (const m of ['from', 'select', 'eq', 'order', 'limit']) query[m] = () => query;
  query.maybeSingle = async () => ({ data: { id: 'i1', auth_data: {} }, error: null });
  return { getSupabaseServiceClient: () => query };
});
vi.mock('./shopifyToken.js', () => ({
  getShopifyAccessToken: async () => ({ shop: 'a.myshopify.com', accessToken: 't' }),
}));

import { returnStateOf, shopifyOrderReturnState } from './orderReturnCheck';

const order = {
  name: '#1001',
  cancelledAt: null,
  displayFinancialStatus: 'PAID',
  returnStatus: 'NO_RETURN',
  currentSubtotalLineItemsQuantity: 2,
};

describe('returnStateOf', () => {
  it.each([
    ['a kept order', {}, null],
    ['a full refund', { displayFinancialStatus: 'REFUNDED' }, 'order_returned'],
    ['every item sent back', { displayFinancialStatus: 'PARTIALLY_REFUNDED', currentSubtotalLineItemsQuantity: 0 }, 'order_returned'],
    ['a partial refund', { displayFinancialStatus: 'PARTIALLY_REFUNDED', currentSubtotalLineItemsQuantity: 1 }, null],
    ['one of two items returned', { returnStatus: 'RETURNED', currentSubtotalLineItemsQuantity: 1 }, null],
    ['a requested return', { returnStatus: 'RETURN_REQUESTED' }, 'return_open'],
    ['a return on its way', { returnStatus: 'IN_PROGRESS' }, 'return_open'],
    ['a cancelled order', { cancelledAt: '2026-12-20T10:00:00Z', displayFinancialStatus: 'REFUNDED' }, 'order_cancelled'],
  ])('%s', (_label, patch, expected) => {
    expect(returnStateOf({ ...order, ...patch })).toBe(expected);
  });
});

describe('shopifyOrderReturnState', () => {
  afterEach(() => vi.unstubAllGlobals());
  const shopify = (nodes: unknown[], status = 200) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: { orders: { nodes } } }), { status })));

  it('reads the exact order, not a similar one the search returned', async () => {
    shopify([{ ...order, displayFinancialStatus: 'REFUNDED' }]);
    expect(await shopifyOrderReturnState('m1', '#1001')).toBe('order_returned');
    expect(await shopifyOrderReturnState('m1', '#100')).toBeNull();
  });

  it('does not hold messages back when Shopify cannot be asked', async () => {
    shopify([], 503);
    expect(await shopifyOrderReturnState('m1', '#1001')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('timeout'))));
    expect(await shopifyOrderReturnState('m1', '#1001')).toBeNull();
  });
});
