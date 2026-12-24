import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  failing: null as string | null,
}));

vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: () => ({
    from: (table: string) => {
      let range: [number, number] = [0, 999];
      const result = () =>
        state.failing === table
          ? { data: null, error: { message: 'boom' } }
          : { data: (state.tables[table] ?? []).slice(range[0], range[1] + 1), error: null };
      const b: any = {
        select: () => b,
        eq: () => b,
        gte: () => b,
        order: () => b,
        range: (from: number, to: number) => {
          range = [from, to];
          return b;
        },
        maybeSingle: async () => {
          const { data, error } = result();
          return { data: data?.[0] ?? null, error };
        },
        then: (resolve: (value: unknown) => unknown) => resolve(result()),
      };
      return b;
    },
  }),
}));
vi.mock('./encryption.js', () => ({ decryptPhone: (value: string) => value }));

import { exportMerchantData } from './dataExport.js';

describe('exportMerchantData', () => {
  beforeEach(() => {
    state.failing = null;
    state.tables = {
      merchants: [{ id: 'm1', name: 'Shop', api_keys: ['k'], webhook_secret: 's' }],
      integrations: [{ id: 'i1', provider: 'shopify', auth_data: { access_token: 'shpat_x' } }],
      orders: Array.from({ length: 2300 }, (_, i) => ({ id: i })),
    };
  });

  it('exports every row, past the 1000 a single query returns', async () => {
    expect((await exportMerchantData('m1')).orders).toHaveLength(2300);
  });

  it('leaves credentials out', async () => {
    const data = await exportMerchantData('m1');
    expect(data.merchant).toEqual({ id: 'm1', name: 'Shop' });
    expect(data.integrations).toEqual([{ id: 'i1', provider: 'shopify' }]);
  });

  it('fails instead of exporting an empty list', async () => {
    state.failing = 'conversations';
    await expect(exportMerchantData('m1')).rejects.toThrow('boom');
  });
});
