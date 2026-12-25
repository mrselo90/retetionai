import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cancel: vi.fn(),
  update: vi.fn(),
  deactivate: vi.fn(),
  subscription: { subscriptionId: 'gid://shopify/AppSubscription/11', billingProvider: 'shopify' },
  addons: [] as Array<Record<string, unknown>>,
  integration: { id: 'i1', auth_data: {} } as object | null,
}));

vi.mock('../middleware/auth.js', () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set('merchantId', 'm1');
    await next();
  },
}));
vi.mock('../lib/billing.js', () => ({
  getMerchantSubscription: async () => mocks.subscription,
  updateMerchantSubscription: mocks.update,
  getPlanLimits: vi.fn(),
  getAvailablePlans: vi.fn(),
  isSubscriptionActive: vi.fn(),
}));
vi.mock('../lib/usageTracking.js', () => ({ getCurrentUsage: vi.fn(), getUsageHistory: vi.fn() }));
vi.mock('../lib/shopifyBilling.js', () => ({
  cancelShopifyRecurringCharge: mocks.cancel,
  createShopifyRecurringCharge: vi.fn(),
  getPlanPrice: vi.fn(),
}));
vi.mock('../lib/addons.js', () => ({
  ADDON_DEFINITIONS: { extra: { key: 'extra', requiredPlan: [] } },
  getMerchantAddons: async () => mocks.addons,
  deactivateAddon: mocks.deactivate,
}));
vi.mock('@recete/shared', () => ({
  getShopifyAccessToken: async () => ({ shop: 's.myshopify.com', accessToken: 't' }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  getSupabaseServiceClient: () => {
    const b: any = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: mocks.integration }) };
    return { from: () => b };
  },
}));

import billing from './billing.js';

const post = (path: string) => billing.request(path, { method: 'POST' });

describe('cancelling a Shopify charge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cancel.mockResolvedValue(true);
    mocks.deactivate.mockResolvedValue(true);
    mocks.integration = { id: 'i1', auth_data: {} };
    mocks.addons = [{ addon_key: 'extra', status: 'active', billing_charge_id: '22' }];
  });

  it('cancels the plan and its add-ons', async () => {
    expect((await post('/cancel')).status).toBe(200);
    expect(mocks.cancel.mock.calls.map((call) => call[2])).toEqual([11, 22]);
    expect(mocks.update).toHaveBeenCalledWith('m1', expect.objectContaining({ status: 'cancelled' }));
    expect(mocks.deactivate).toHaveBeenCalledWith('m1', 'extra');
  });

  it('changes nothing when Shopify refuses', async () => {
    mocks.cancel.mockResolvedValue(false);
    expect((await post('/cancel')).status).toBe(502);
    expect((await post('/addons/extra/cancel')).status).toBe(502);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.deactivate).not.toHaveBeenCalled();
  });

  it('changes nothing when the store is not connected to Shopify', async () => {
    mocks.integration = null;
    expect((await post('/cancel')).status).toBe(502);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('keeps an add-on active when only its charge could not be cancelled', async () => {
    mocks.cancel.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await post('/cancel')).status).toBe(200);
    expect(mocks.deactivate).not.toHaveBeenCalled();
  });
});
