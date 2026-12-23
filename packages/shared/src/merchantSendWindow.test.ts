import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => new Map<string, string>());
vi.mock('./redis.js', () => ({
  getRedisCommandClient: () => ({
    get: async (key: string) => cache.get(key) ?? null,
    set: async (key: string, value: string) => void cache.set(key, value),
  }),
}));
vi.mock('./supabase.js', () => {
  const query: Record<string, unknown> = {};
  for (const m of ['from', 'select', 'eq', 'order', 'limit']) query[m] = () => query;
  query.maybeSingle = async () => ({ data: { id: 'i1', auth_data: {} }, error: null });
  return { getSupabaseServiceClient: () => query };
});
vi.mock('./shopifyToken.js', () => ({
  getShopifyAccessToken: async () => ({ shop: 'a.myshopify.com', accessToken: 't' }),
}));

import { sendWindowForMerchant } from './merchantSendWindow';
import { automatedSendTime } from './sendWindow';

const shopify = (status: number, ianaTimezone?: string) =>
  vi.fn(async () => new Response(JSON.stringify({ data: { shop: { ianaTimezone } } }), { status }));

describe('sendWindowForMerchant', () => {
  beforeEach(() => cache.clear());
  afterEach(() => vi.unstubAllGlobals());

  it("uses the store's timezone: 07:00 UTC is night in New York", async () => {
    vi.stubGlobal('fetch', shopify(200, 'America/New_York'));
    const window = await sendWindowForMerchant('m1');
    const at = automatedSendTime(new Date('2026-12-23T07:00:00Z'), new Date('2026-12-23T07:00:00Z'), window);
    expect(at.toISOString()).toBe('2026-12-23T14:00:00.000Z');
  });

  it('asks Shopify once, then again after a week', async () => {
    const fetchMock = shopify(200, 'Europe/London');
    vi.stubGlobal('fetch', fetchMock);
    const now = Date.now();
    await sendWindowForMerchant('m1', now);
    await sendWindowForMerchant('m1', now + 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await sendWindowForMerchant('m1', now + 8 * 24 * 3600_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the last known timezone when Shopify fails, and has a default without one', async () => {
    const now = Date.now();
    vi.stubGlobal('fetch', shopify(200, 'Europe/London'));
    await sendWindowForMerchant('m1', now);
    vi.stubGlobal('fetch', shopify(503));
    expect((await sendWindowForMerchant('m1', now + 8 * 24 * 3600_000)).timeZone).toBe('Europe/London');
    expect((await sendWindowForMerchant('m2', now)).timeZone).toBe('Europe/Istanbul');
  });

  it('ignores a timezone this runtime does not know', async () => {
    vi.stubGlobal('fetch', shopify(200, 'Mars/Olympus'));
    expect((await sendWindowForMerchant('m1')).timeZone).toBe('Europe/Istanbul');
  });
});
