import { describe, expect, it, vi } from 'vitest';

// planAutoSetup's module imports services that load the Prisma client, which CI
// does not generate before tests. Only pure functions are tested here.
vi.mock('../platform.server', () => ({}));
vi.mock('./bulkDraft.server', () => ({ startBulkDraft: vi.fn() }));
vi.mock('./productCatalog.server', () => ({ fetchFullShopifyCatalog: vi.fn() }));
vi.mock('./persistMessagingSetup', () => ({ persistMessagingSetup: vi.fn() }));
vi.mock('../services/planService.server', () => ({ getPlanSnapshotByDomain: vi.fn() }));
import { pickPreviewProducts, productsBeyondPreview } from './preview';
import { planAutoSetup } from './autoSetup.server';
import { getSetupProgress } from './setupProgress';
import type { ShopifyMerchantOverview } from '../platform.server';

const p = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Product ${id}`,
  status: 'ACTIVE',
  descriptionHtml: '<p>Nice.</p>',
  ...extra,
});

describe('pickPreviewProducts', () => {
  it('prefers active products with a description, then catalog order', () => {
    const picks = pickPreviewProducts(
      [p('1', { descriptionHtml: '' }), p('2', { status: 'DRAFT' }), p('3'), p('4'), p('5')],
      [],
      3
    );
    expect(picks.map((x) => x.id)).toEqual(['3', '4', '5']);
  });

  it('never picks a gift card and prefers the richest description', () => {
    const picks = pickPreviewProducts(
      [
        p('gift', { title: 'Gift Card', descriptionHtml: '<p>Gift card for purchases at the store.</p>' }),
        p('typed', { productType: 'Gift Card' }),
        p('short', { descriptionHtml: '<p>Serum.</p>' }),
        p('long', { descriptionHtml: '<p>Apply 2-3 drops morning and evening. Avoid the eye area.</p>' }),
      ],
      [],
      3
    );
    expect(picks.map((x) => x.id)).toEqual(['long', 'short']);
  });

  it('skips products drafted before and answers none for a count of 0', () => {
    expect(pickPreviewProducts([p('1'), p('2')], ['1'], 3).map((x) => x.id)).toEqual(['2']);
    expect(pickPreviewProducts([p('1')], [], 0)).toEqual([]);
  });
});

function overview(over: Partial<ShopifyMerchantOverview> = {}): ShopifyMerchantOverview {
  return {
    merchant: { id: 'm', name: 'Shop', subscription_status: 'trial' },
    shop: 'shop.myshopify.com',
    integration: { id: 'i', provider: 'shopify', status: 'active' },
    metrics: { totalOrders: 0, activeUsers: 0, totalProducts: 3, responseRate: 0 },
    analytics: {
      avgSentiment: 0,
      returnRate: 0,
      preventedReturns: 0,
      totalConversations: 0,
      resolvedConversations: 0,
    },
    settings: { notificationPhone: null, personaSettings: {} },
    integrations: [],
    products: [],
    recentOrders: [],
    preview: { draftKeys: ['a', 'b', 'c'] },
    ...over,
  } as ShopifyMerchantOverview;
}

describe('products drafted in the preview', () => {
  it('are not counted as set up before a plan', () => {
    expect(productsBeyondPreview(3, ['a', 'b', 'c'])).toBe(0);
    expect(productsBeyondPreview(5, ['a'])).toBe(4);
    expect(productsBeyondPreview(2, undefined)).toBe(2);
    expect(getSetupProgress(overview(), false).hasProducts).toBe(false);
  });

  it('count once the plan is approved', () => {
    expect(getSetupProgress(overview(), true).hasProducts).toBe(true);
  });

  it('do not stop auto-setup from drafting the rest of the catalog', () => {
    expect(planAutoSetup(overview(), true)?.products).toBe(true);
    // A product set up outside the preview: the merchant did it, leave it.
    expect(
      planAutoSetup(
        overview({
          metrics: { totalOrders: 0, activeUsers: 0, totalProducts: 4, responseRate: 0 },
        }),
        true
      )?.products
    ).toBe(false);
  });
});
