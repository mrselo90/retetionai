import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@recete/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@recete/shared')>();
  return {
    ...actual,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    getSupabaseServiceClient: vi.fn(),
  };
});

import { SHOPIFY_ADMIN_API_VERSION, getSupabaseServiceClient } from '@recete/shared';
import { getShopifyRecurringCharge, handleShopifyBillingWebhook } from './shopifyBilling.js';

describe('getShopifyRecurringCharge', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the subscription through node() on the shared API version', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: { node: { status: 'ACTIVE', createdAt: '2026-10-01T00:00:00Z' } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const charge = await getShopifyRecurringCharge('demo.myshopify.com', 'token', 123);

    expect(charge).toEqual({ status: 'active', createdAt: '2026-10-01T00:00:00Z', updatedAt: '' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://demo.myshopify.com/admin/api/${SHOPIFY_ADMIN_API_VERSION}/graphql.json`);
    const body = JSON.parse(String(init.body));
    expect(body.query).toContain('node(id: $id)');
    expect(body.query).not.toMatch(/^\s*appSubscription\(/m);
    expect(body.variables).toEqual({ id: 'gid://shopify/AppSubscription/123' });
  });

  it('returns null when the id is not an app subscription', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { node: null } }), { status: 200 })));
    expect(await getShopifyRecurringCharge('demo.myshopify.com', 'token', 999)).toBeNull();
  });
});

function fakeMerchants(storedSubscriptionId: string | null) {
  const update = vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) }));
  const maybeSingle = vi.fn().mockResolvedValue({
    data: { subscription_id: storedSubscriptionId },
    error: null,
  });
  const client = {
    from: vi.fn(() => ({
      select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle })) })),
      update,
    })),
  };
  vi.mocked(getSupabaseServiceClient).mockReturnValue(client as any);
  return { update };
}

describe('handleShopifyBillingWebhook', () => {
  it('ignores add-on subscriptions', async () => {
    const { update } = fakeMerchants('111');
    expect(await handleShopifyBillingWebhook('m-1', '222', 'CANCELLED', { subscriptionName: 'Add-on: AI Vision' })).toBe(true);
    expect(update).not.toHaveBeenCalled();
  });

  it('does not treat an unknown status as active', async () => {
    const { update } = fakeMerchants('111');
    expect(await handleShopifyBillingWebhook('m-1', '111', 'SOMETHING_NEW')).toBe(true);
    expect(update).not.toHaveBeenCalled();
  });

  it('does not downgrade the merchant for a cancelled subscription that is not the current plan', async () => {
    const { update } = fakeMerchants('111');
    expect(await handleShopifyBillingWebhook('m-1', '222', 'CANCELLED', { subscriptionName: 'Growth' })).toBe(true);
    expect(update).not.toHaveBeenCalled();
  });

  it('cancels when the event is for the stored subscription (GID or numeric)', async () => {
    const { update } = fakeMerchants('gid://shopify/AppSubscription/111');
    expect(await handleShopifyBillingWebhook('m-1', '111', 'CANCELLED', { subscriptionName: 'Growth' })).toBe(true);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ subscription_status: 'cancelled', subscription_id: '111', cancelled_at: expect.any(String) })
    );
  });

  it('applies an ACTIVE event for a new subscription (a newly approved plan)', async () => {
    const { update } = fakeMerchants('111');
    expect(await handleShopifyBillingWebhook('m-1', '333', 'ACTIVE', { subscriptionName: 'Pro' })).toBe(true);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ subscription_status: 'active', subscription_id: '333', cancelled_at: null })
    );
  });

  it('ignores a cancelled event when no subscription is stored', async () => {
    const { update } = fakeMerchants(null);
    await handleShopifyBillingWebhook('m-1', '444', 'EXPIRED');
    expect(update).not.toHaveBeenCalled();
  });
});
