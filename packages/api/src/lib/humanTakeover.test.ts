import { describe, expect, it } from 'vitest';
import { getHumanThreads, humanHandling, merchantTookOver } from './humanTakeover.js';

const now = new Date('2026-12-25T12:00:00Z');
const thread = (id: string, updated_at: string, escalation_reason: string | null = null) => ({ id, updated_at, escalation_reason });

describe('humanHandling', () => {
  it('counts this thread however old it is', () => {
    expect(humanHandling([thread('c1', '2026-11-01T00:00:00Z')], 'c1', now)).toBe('this_thread');
  });

  it("counts the customer's other threads only while recent", () => {
    expect(humanHandling([thread('c2', '2026-12-24T12:00:00Z')], 'c1', now)).toBe('other_thread');
    expect(humanHandling([thread('c2', '2026-12-20T12:00:00Z')], 'c1', now)).toBeNull();
    expect(humanHandling([], 'c1', now)).toBeNull();
  });
});

describe('merchantTookOver', () => {
  it('tells a merchant from the assistant handing over', () => {
    const at = now.toISOString();
    expect(merchantTookOver([thread('c1', at, 'merchant_reply_phone')], 'c1', now)).toBe(true);
    expect(merchantTookOver([thread('c1', at, 'medical_advice')], 'c1', now)).toBe(false);
    expect(merchantTookOver([thread('c1', at)], 'c1', now)).toBe(false);
  });
});

it('throws rather than report nobody when the read fails', async () => {
  const b: any = { select: () => b, eq: () => b, then: (r: any) => r({ data: null, error: { message: 'timeout' } }) };
  await expect(getHumanThreads({ from: () => b } as any, { merchantId: 'm1', userId: 'u1' })).rejects.toThrow('timeout');
});
