import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

const state = vi.hoisted(() => ({ rows: [] as any[] }));

vi.mock('../middleware/auth.js', () => ({
  authMiddleware: vi.fn(async (c: any, next: any) => {
    c.set('merchantId', 'merchant-1');
    await next();
  }),
}));

vi.mock('@recete/shared', () => {
  // Minimal chainable query: list awaits to all rows, .single() to the first.
  const query = () => {
    const q: any = {
      select: () => q,
      eq: () => q,
      order: () => q,
      single: async () => ({ data: state.rows[0] ?? null, error: null }),
      then: (resolve: any) => resolve({ data: state.rows, error: null }),
    };
    return q;
  };
  return {
    getSupabaseServiceClient: () => ({ from: () => query() }),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

import integrationRoutes, { publicAuthData } from './integrations.js';

const app = new Hono().route('/api/integrations', integrationRoutes);

const shopifyRow = {
  id: 'int-1',
  provider: 'shopify',
  status: 'active',
  auth_type: 'oauth',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  auth_data: {
    shop: 'demo.myshopify.com',
    scope: 'read_products,read_orders',
    access_token: 'shpat_secret',
    refresh_token: 'shprt_secret',
    expires_at: '2026-01-01T01:00:00Z',
  },
};

describe('integration responses never carry secrets', () => {
  beforeEach(() => {
    state.rows = [];
  });

  it('GET /:id returns only shop and scope from auth_data', async () => {
    state.rows = [shopifyRow];
    const res = await app.request('/api/integrations/int-1');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.integration.auth_data).toEqual({
      shop: 'demo.myshopify.com',
      scope: 'read_products,read_orders',
    });
    expect(body.integration.shop_domain).toBe('demo.myshopify.com');
    expect(JSON.stringify(body)).not.toMatch(/shpat_|shprt_|token/);
  });

  it('GET /:id strips API keys of other providers', async () => {
    state.rows = [
      {
        ...shopifyRow,
        provider: 'woocommerce',
        auth_data: { consumer_key: 'ck_x', consumer_secret: 'cs_x', store_url: 'https://s' },
      },
    ];
    const body = await (await app.request('/api/integrations/int-1')).json();
    expect(body.integration.auth_data).toEqual({});
    expect(JSON.stringify(body)).not.toMatch(/ck_x|cs_x/);
  });

  it('GET / lists the shop domain without auth_data', async () => {
    state.rows = [shopifyRow];
    const body = await (await app.request('/api/integrations')).json();
    expect(body.integrations).toHaveLength(1);
    expect(body.integrations[0].shop_domain).toBe('demo.myshopify.com');
    expect(body.integrations[0]).not.toHaveProperty('auth_data');
    expect(JSON.stringify(body)).not.toMatch(/shpat_|shprt_/);
  });

  it('publicAuthData ignores non-objects and non-string fields', () => {
    expect(publicAuthData(null)).toEqual({});
    expect(publicAuthData(['x'])).toEqual({});
    expect(publicAuthData({ shop: 1, scope: { a: 1 }, access_token: 't' })).toEqual({});
  });
});
