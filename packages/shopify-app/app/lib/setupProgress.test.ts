import { describe, expect, it } from 'vitest';
import type { ShopifyMerchantOverview } from '../platform.server';
import { getSetupProgress } from './setupProgress';

function overview(totalProducts = 3): ShopifyMerchantOverview {
  return {
    merchant: { id: 'm1', name: 'Shop', subscription_status: 'active' },
    metrics: { totalOrders: 0, activeUsers: 0, totalProducts, responseRate: 0 },
    settings: { personaSettings: { bot_name: 'Ada' }, notificationPhone: null },
    products: [],
  } as unknown as ShopifyMerchantOverview;
}

describe('getSetupProgress', () => {
  it('is complete with WhatsApp connected', () => {
    const progress = getSetupProgress(overview(), true, { enabled: true, connected: true });
    expect(progress.setupComplete).toBe(true);
    expect(progress.totalSteps).toBe(4);
  });

  it('leaves the WhatsApp step out when connecting is not available', () => {
    const progress = getSetupProgress(overview(), true, { enabled: false, connected: false });
    expect(progress.whatsappRequired).toBe(false);
    expect(progress.setupComplete).toBe(true);
  });

  it('keeps the WhatsApp step, not done, when its status could not be read', () => {
    const progress = getSetupProgress(overview(), true, {
      enabled: true,
      connected: false,
      unknown: true,
    });
    expect(progress.whatsappRequired).toBe(true);
    expect(progress.whatsappUnknown).toBe(true);
    expect(progress.hasWhatsApp).toBe(false);
    expect(progress.setupComplete).toBe(false);
    expect(progress.nextStep).toBe('whatsapp');
  });

  it('tells an ended plan from a store that never had one', () => {
    const withStatus = (subscription_status: string) => {
      const data = overview();
      return { ...data, merchant: { ...data.merchant, subscription_status } };
    };
    expect(getSetupProgress(withStatus('cancelled'), false).planEnded).toBe(true);
    expect(getSetupProgress(withStatus('trial'), false).planEnded).toBe(false);
    expect(getSetupProgress(withStatus('cancelled'), true).planEnded).toBe(false);
  });

  it('counts a store with no products as not done', () => {
    const progress = getSetupProgress(overview(0), true, { enabled: true, connected: true });
    expect(progress.nextStep).toBe('products');
  });
});
