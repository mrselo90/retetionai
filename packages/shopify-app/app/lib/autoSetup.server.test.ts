import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../platform.server', () => ({
  fetchMerchantMultiLangSettings: vi.fn(),
  updateMerchantSettings: vi.fn(),
}));
vi.mock('./bulkDraft.server', () => ({ startBulkDraft: vi.fn() }));
vi.mock('./productCatalog.server', () => ({ fetchFullShopifyCatalog: vi.fn() }));
vi.mock('./persistMessagingSetup', () => ({ persistMessagingSetup: vi.fn() }));
vi.mock('../services/planService.server', () => ({ getPlanSnapshotByDomain: vi.fn() }));

import { fetchMerchantMultiLangSettings, updateMerchantSettings } from '../platform.server';
import type { ShopifyMerchantOverview } from '../platform.server';
import { startBulkDraft } from './bulkDraft.server';
import { fetchFullShopifyCatalog } from './productCatalog.server';
import { persistMessagingSetup } from './persistMessagingSetup';
import { getPlanSnapshotByDomain } from '../services/planService.server';
import {
  PRODUCT_RETRY_MS,
  languageForCountry,
  planAutoSetup,
  productDraftLimit,
  resolveProductDraftLimit,
  runAutoSetupIfDue,
} from './autoSetup.server';

function overview(
  persona: Record<string, string> = {},
  totalProducts = 0
): ShopifyMerchantOverview {
  return {
    merchant: { id: 'm1', name: 'Black Eagle' },
    shop: 'shop.myshopify.com',
    metrics: { totalOrders: 0, activeUsers: 0, totalProducts, responseRate: 0 },
    settings: { personaSettings: persona },
    products: [],
  } as unknown as ShopifyMerchantOverview;
}

describe('planAutoSetup', () => {
  it('waits for the plan approval', () => {
    expect(planAutoSetup(overview(), false)).toBeNull();
  });

  it('fills the welcome step once, on the first run', () => {
    expect(planAutoSetup(overview({ auto_setup_at: '2026-10-25T10:00:00Z' }, 3), true)).toBeNull();
    expect(planAutoSetup(overview({ auto_setup_at: '2026-10-25T10:00:00Z' }), true)).toEqual({
      messaging: false,
      products: true,
    });
  });

  it('does only the steps the merchant has not done', () => {
    expect(planAutoSetup(overview(), true)).toEqual({ messaging: true, products: true });
    // The first run still records itself when there is nothing to do.
    expect(planAutoSetup(overview({ bot_name: 'Ada' }, 3), true)).toEqual({ messaging: false, products: false });
    expect(planAutoSetup(overview({ onboarding_settings_configured_at: 'x' }), true)).toEqual({
      messaging: false,
      products: true,
    });
  });

  it('retries the product step at most every PRODUCT_RETRY_MS until a job started', () => {
    const now = Date.parse('2026-12-08T12:00:00Z');
    const ran = { auto_setup_at: '2026-12-08T11:00:00Z' };
    const recent = new Date(now - PRODUCT_RETRY_MS + 60_000).toISOString();
    const old = new Date(now - PRODUCT_RETRY_MS - 1).toISOString();
    expect(planAutoSetup(overview({ ...ran, auto_setup_products_tried_at: recent }), true, now)).toBeNull();
    expect(planAutoSetup(overview({ ...ran, auto_setup_products_tried_at: old }), true, now)).toEqual({
      messaging: false,
      products: true,
    });
    expect(
      planAutoSetup(overview({ ...ran, auto_setup_products_tried_at: old, auto_setup_products_at: old }), true, now)
    ).toBeNull();
  });
});

describe('productDraftLimit', () => {
  it('caps at the bulk draft limit and the plan limit', () => {
    expect(productDraftLimit(20)).toBe(20);
    expect(productDraftLimit(500)).toBe(50);
    expect(productDraftLimit(null)).toBe(50);
  });

  it('reads the limit from the approved plan name before the stored plan', async () => {
    vi.mocked(getPlanSnapshotByDomain).mockReset().mockResolvedValue({ recipeLimit: 20 } as never);
    expect(await resolveProductDraftLimit('shop.myshopify.com', 'Growth')).toBe(50);
    expect(await resolveProductDraftLimit('shop.myshopify.com', 'Starter')).toBe(20);
    expect(getPlanSnapshotByDomain).not.toHaveBeenCalled();
    expect(await resolveProductDraftLimit('shop.myshopify.com', null)).toBe(20);
  });
});

describe('languageForCountry', () => {
  it('maps the supported countries and defaults to English', () => {
    expect(languageForCountry('TR')).toBe('tr');
    expect(languageForCountry('hu')).toBe('hu');
    expect(languageForCountry('AT')).toBe('de');
    expect(languageForCountry('CY')).toBe('el');
    expect(languageForCountry('FR')).toBe('en');
    expect(languageForCountry(null)).toBe('en');
  });
});

describe('runAutoSetupIfDue', () => {
  const graphql = vi.fn(async () =>
    Response.json({ data: { shop: { name: 'Black Eagle Store', billingAddress: { countryCodeV2: 'HU' } } } })
  );
  const request = new Request('https://app.test/app/bootstrap');

  beforeEach(() => {
    vi.mocked(updateMerchantSettings).mockReset().mockResolvedValue({});
    vi.mocked(fetchMerchantMultiLangSettings)
      .mockReset()
      .mockResolvedValue({ settings: { enabled_langs: ['en'] } } as never);
    vi.mocked(persistMessagingSetup).mockReset().mockResolvedValue({ ok: true, message: '' });
    vi.mocked(fetchFullShopifyCatalog)
      .mockReset()
      .mockResolvedValue({ products: [{ id: 'p1' }, { id: 'p2' }] } as never);
    vi.mocked(startBulkDraft).mockReset().mockResolvedValue({ ok: true } as never);
    vi.mocked(getPlanSnapshotByDomain).mockReset().mockResolvedValue({ recipeLimit: 20 } as never);
  });

  it('records the run, fills the welcome step from the store and drafts the products', async () => {
    const started = await runAutoSetupIfDue({
      request,
      shop: 'shop.myshopify.com',
      overview: overview(),
      billingApproved: true,
      graphql,
    });

    expect(started).toBe(true);
    expect(updateMerchantSettings).toHaveBeenCalledWith(request, {
      persona_settings: { auto_setup_at: expect.any(String), auto_setup_products_tried_at: expect.any(String) },
    });
    expect(updateMerchantSettings).toHaveBeenCalledWith(request, {
      persona_settings: { auto_setup_products_at: expect.any(String) },
    });
    // Starter (the stored plan): 20 products, not the bulk limit of 50.
    expect(fetchFullShopifyCatalog).toHaveBeenCalledWith(request, { maxProducts: 20 });
    expect(persistMessagingSetup).toHaveBeenCalledWith(request, 'shop.myshopify.com', {
      botName: 'Black Eagle Store',
      defaultLanguage: 'hu',
      enabledLangs: ['hu', 'en'],
    });
    expect(startBulkDraft).toHaveBeenCalledWith({
      request,
      shopDomain: 'shop.myshopify.com',
      shopifyProductIds: ['p1', 'p2'],
    });
  });

  it('leaves a store that set itself up alone', async () => {
    const started = await runAutoSetupIfDue({
      request,
      shop: 'shop.myshopify.com',
      overview: overview({ bot_name: 'Ada' }, 4),
      billingApproved: true,
      graphql,
    });

    expect(started).toBe(true);
    expect(persistMessagingSetup).not.toHaveBeenCalled();
    expect(startBulkDraft).not.toHaveBeenCalled();
  });

  it('does nothing before the plan is approved', async () => {
    const started = await runAutoSetupIfDue({
      request,
      shop: 'shop.myshopify.com',
      overview: overview(),
      billingApproved: false,
      graphql,
    });

    expect(started).toBe(false);
    expect(updateMerchantSettings).not.toHaveBeenCalled();
  });

  it('leaves the product step open when the store has no products yet', async () => {
    vi.mocked(fetchFullShopifyCatalog).mockResolvedValue({ products: [] } as never);
    const started = await runAutoSetupIfDue({
      request,
      shop: 'shop.myshopify.com',
      overview: overview({ bot_name: 'Ada' }),
      billingApproved: true,
      graphql,
    });

    expect(started).toBe(true);
    expect(startBulkDraft).not.toHaveBeenCalled();
    expect(updateMerchantSettings).toHaveBeenCalledTimes(1);
    expect(updateMerchantSettings).toHaveBeenCalledWith(request, {
      persona_settings: { auto_setup_at: expect.any(String), auto_setup_products_tried_at: expect.any(String) },
    });
  });

  it('retries the product step only, and marks it done once a job starts', async () => {
    const started = await runAutoSetupIfDue({
      request,
      shop: 'shop.myshopify.com',
      overview: overview({ auto_setup_at: '2026-12-08T11:00:00Z' }),
      billingApproved: true,
      graphql,
      planName: 'Growth',
    });

    expect(started).toBe(true);
    expect(persistMessagingSetup).not.toHaveBeenCalled();
    expect(fetchFullShopifyCatalog).toHaveBeenCalledWith(request, { maxProducts: 50 });
    expect(updateMerchantSettings).toHaveBeenNthCalledWith(1, request, {
      persona_settings: { auto_setup_products_tried_at: expect.any(String) },
    });
    expect(updateMerchantSettings).toHaveBeenNthCalledWith(2, request, {
      persona_settings: { auto_setup_products_at: expect.any(String) },
    });
  });

  it('does not mark the product step done when the job fails to start', async () => {
    vi.mocked(startBulkDraft).mockResolvedValue({ ok: false, error: 'nope' });
    const started = await runAutoSetupIfDue({
      request,
      shop: 'shop.myshopify.com',
      overview: overview({ auto_setup_at: '2026-12-08T11:00:00Z' }),
      billingApproved: true,
      graphql,
    });

    expect(started).toBe(false);
    expect(updateMerchantSettings).toHaveBeenCalledTimes(1);
  });
});
