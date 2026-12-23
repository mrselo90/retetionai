import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

const merchant = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));

vi.mock('../middleware/auth.js', () => ({
  authMiddleware: vi.fn(async (c: any) => c.json({ error: 'Unauthorized' }, 401)),
}));

vi.mock('@recete/shared', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  getSupabaseServiceClient: vi.fn(() => {
    const query: any = { maybeSingle: async () => ({ data: merchant.row, error: null }) };
    for (const m of ['from', 'select', 'eq']) query[m] = () => query;
    return query;
  }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const findShopifyIntegration = vi.fn();
vi.mock('../lib/shopifyIntegrationLookup.js', () => ({
  findShopifyIntegration: (...args: any[]) => findShopifyIntegration(...args),
}));

const handleShopifyBillingWebhook = vi.fn();
vi.mock('../lib/shopifyBilling.js', () => ({
  handleShopifyBillingWebhook: (...args: any[]) => handleShopifyBillingWebhook(...args),
}));

vi.mock('../lib/cache.js', () => ({
  getCachedApiResponse: vi.fn(),
  setCachedApiResponse: vi.fn(),
  invalidateMerchantOverviewCache: vi.fn(),
}));

import shopifyRoutes from './shopify.js';

const app = new Hono().route('/api/integrations/shopify', shopifyRoutes);

function post(body: unknown, secret = 'secret-123') {
  return app.request('/api/integrations/shopify/subscription-sync', {
    method: 'POST',
    headers: { 'X-Internal-Secret': secret, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /subscription-sync', () => {
  beforeEach(() => {
    process.env.INTERNAL_SERVICE_SECRET = 'secret-123';
    delete process.env.PLATFORM_INTERNAL_SECRET;
    findShopifyIntegration.mockReset();
    handleShopifyBillingWebhook.mockReset();
  });

  it('rejects a wrong secret', async () => {
    const res = await post({ shop: 'a.myshopify.com', subscriptionId: '1' }, 'nope');
    expect(res.status).toBe(403);
    expect(handleShopifyBillingWebhook).not.toHaveBeenCalled();
  });

  it('marks the shop merchant active with the numeric charge id', async () => {
    findShopifyIntegration.mockResolvedValue({ integration: { merchant_id: 'm-1' }, error: null });
    handleShopifyBillingWebhook.mockResolvedValue(true);
    const res = await post({ shop: 'a', subscriptionId: 'gid://shopify/AppSubscription/987' });
    expect(res.status).toBe(200);
    expect(findShopifyIntegration).toHaveBeenCalledWith(expect.anything(), 'a.myshopify.com', {
      activeOnly: true,
    });
    expect(handleShopifyBillingWebhook).toHaveBeenCalledWith('m-1', '987', 'active');
  });

  it('404s an unknown shop without touching billing', async () => {
    findShopifyIntegration.mockResolvedValue({ integration: null, error: null });
    const res = await post({ shop: 'a.myshopify.com', subscriptionId: '1' });
    expect(res.status).toBe(404);
    expect(handleShopifyBillingWebhook).not.toHaveBeenCalled();
  });

  it('ends a plan Shopify no longer has, unless it was not billed by Shopify or just changed', async () => {
    findShopifyIntegration.mockResolvedValue({ integration: { merchant_id: 'm-1' }, error: null });
    handleShopifyBillingWebhook.mockResolvedValue(true);
    const hourAgo = new Date(Date.now() - 3600_000).toISOString();
    const active = { subscription_id: '987', subscription_status: 'active', updated_at: hourAgo };

    for (const row of [
      { ...active, subscription_id: null },
      { ...active, subscription_status: 'trial' },
      { ...active, updated_at: new Date().toISOString() },
    ]) {
      merchant.row = row;
      expect(await (await post({ shop: 'a', inactive: true })).json()).toEqual({ ok: true, changed: false });
    }
    expect(handleShopifyBillingWebhook).not.toHaveBeenCalled();

    merchant.row = active;
    expect(await (await post({ shop: 'a', inactive: true })).json()).toEqual({ ok: true, changed: true });
    expect(handleShopifyBillingWebhook).toHaveBeenCalledWith('m-1', '987', 'cancelled');
  });

  it('400s without a subscription id', async () => {
    expect((await post({ shop: 'a.myshopify.com' })).status).toBe(400);
  });
});
