import { describe, expect, it, vi } from 'vitest';

vi.mock('@recete/shared', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  getSupabaseServiceClient: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { pickEarlierOrderProduct } from './aiAgent.js';

const earlierProducts = [
  { id: 'p-serum', name: 'Vitamin C Serum' },
  { id: 'p-cream', name: 'Night Repair Cream' },
];

describe('pickEarlierOrderProduct', () => {
  it('picks a product from an earlier order when the message names it', () => {
    const picked = pickEarlierOrderProduct({
      message: 'How do I use the Night Repair Cream?',
      conversationHistory: [],
      earlierProducts,
      lang: 'en',
    });
    expect(picked?.id).toBe('p-cream');
  });

  it('does not switch on a vague question', () => {
    expect(
      pickEarlierOrderProduct({ message: 'How often should I use it?', conversationHistory: [], earlierProducts, lang: 'en' }),
    ).toBeNull();
  });

  it('returns null when there are no earlier products', () => {
    expect(
      pickEarlierOrderProduct({ message: 'Vitamin C Serum?', conversationHistory: [], earlierProducts: [], lang: 'en' }),
    ).toBeNull();
  });
});
