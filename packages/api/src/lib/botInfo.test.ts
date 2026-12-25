import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ read: vi.fn(), upsert: vi.fn() }));
vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: () => ({
    from: () => ({ select: () => ({ eq: db.read }), upsert: db.upsert }),
  }),
}));

import { getMerchantBotInfo, setMerchantBotInfoKey } from './botInfo.js';

describe('bot info', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns the saved texts, and none for a merchant without any', async () => {
    db.read.mockResolvedValueOnce({ data: [{ key: 'bot_boundaries', value: 'No advice' }], error: null });
    expect(await getMerchantBotInfo('m1')).toEqual({ bot_boundaries: 'No advice' });
    db.read.mockResolvedValueOnce({ data: [], error: null });
    expect(await getMerchantBotInfo('m1')).toEqual({});
  });

  it('fails instead of reporting "none" when they cannot be read', async () => {
    db.read.mockResolvedValue({ data: null, error: { message: 'timeout' } });
    await expect(getMerchantBotInfo('m1')).rejects.toThrow('timeout');
  });

  it('fails when a text was not saved', async () => {
    db.upsert.mockResolvedValue({ error: { message: 'timeout' } });
    await expect(setMerchantBotInfoKey('m1', 'bot_boundaries', 'x')).rejects.toThrow('timeout');
  });
});
