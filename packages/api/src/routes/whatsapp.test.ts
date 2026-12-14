import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

const state = vi.hoisted(() => ({
  recipient: null as { userId: string } | null,
  consent: null as string | null,
  lookups: [] as Array<{ phone: string; merchantId: string }>,
  userFilters: [] as Array<[string, unknown]>,
  sends: [] as Array<{ to: string; text: string }>,
}));

vi.mock('../middleware/auth.js', () => ({
  authMiddleware: vi.fn(async (c: any, next: any) => {
    c.set('merchantId', 'merchant-1');
    await next();
  }),
}));

vi.mock('../middleware/billingMiddleware.js', () => ({
  requireActiveSubscription: vi.fn(async (_c: any, next: any) => next()),
}));

vi.mock('../lib/conversation.js', () => ({
  findUserByPhone: vi.fn(async (phone: string, merchantId: string) => {
    state.lookups.push({ phone, merchantId });
    return state.recipient;
  }),
}));

vi.mock('../lib/whatsapp.js', () => ({
  getEffectiveWhatsAppCredentials: vi.fn(async () => ({ provider: 'wa_worker' })),
  sendWhatsAppMessage: vi.fn(async (msg: { to: string; text: string }) => {
    state.sends.push({ to: msg.to, text: msg.text });
    return { success: true, messageId: 'm-1' };
  }),
}));

vi.mock('../lib/whatsappInboundProcessor.js', () => ({
  processWhatsAppInboundEvent: vi.fn(),
}));

vi.mock('@recete/shared', () => {
  const q: any = {
    select: () => q,
    eq: (col: string, val: unknown) => {
      state.userFilters.push([col, val]);
      return q;
    },
    maybeSingle: async () => ({
      data: state.consent === null ? null : { consent_status: state.consent },
      error: null,
    }),
  };
  return {
    getSupabaseServiceClient: () => ({ from: () => q }),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

import whatsappRoutes from './whatsapp.js';

const app = new Hono().route('/api/whatsapp', whatsappRoutes);

function send(body: unknown) {
  return app.request('/api/whatsapp/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/whatsapp/send', () => {
  beforeEach(() => {
    state.recipient = null;
    state.consent = null;
    state.lookups = [];
    state.userFilters = [];
    state.sends = [];
  });

  it('sends to an opted-in customer of the merchant', async () => {
    state.recipient = { userId: 'user-1' };
    state.consent = 'opt_in';

    const res = await send({ to: '+447700900123', text: 'Hello' });

    expect(res.status).toBe(200);
    expect(state.lookups).toEqual([{ phone: '+447700900123', merchantId: 'merchant-1' }]);
    expect(state.userFilters).toEqual([
      ['id', 'user-1'],
      ['merchant_id', 'merchant-1'],
    ]);
    expect(state.sends).toEqual([{ to: '+447700900123', text: 'Hello' }]);
  });

  it('refuses a number that is not one of the merchant’s customers', async () => {
    const res = await send({ to: '+447700900999', text: 'Hello' });
    expect(res.status).toBe(403);
    expect(state.sends).toHaveLength(0);
  });

  it.each(['pending', 'opt_out', null])('refuses a customer with consent %s', async (consent) => {
    state.recipient = { userId: 'user-1' };
    state.consent = consent;
    const res = await send({ to: '+447700900123', text: 'Hello' });
    expect(res.status).toBe(403);
    expect(state.sends).toHaveLength(0);
  });

  it('rejects missing or non-string fields', async () => {
    expect((await send({ to: '+447700900123' })).status).toBe(400);
    expect((await send({ to: 447700900123, text: 'x' })).status).toBe(400);
    expect(state.lookups).toHaveLength(0);
  });
});
