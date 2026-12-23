import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ merchant: {} as Record<string, unknown>, connected: true }));
const send = vi.hoisted(() => vi.fn());
vi.mock('@recete/shared', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  getSupabaseServiceClient: () => ({
    from: (table: string) => {
      const query: Record<string, unknown> = {
        maybeSingle: async () => ({
          data: table === 'merchants' ? state.merchant : { auth_data: { shop: 'my-store.myshopify.com' } },
          error: null,
        }),
      };
      for (const m of ['select', 'eq', 'limit']) query[m] = () => query;
      return query;
    },
  }),
}));
vi.mock('./whatsapp.js', () => ({
  sendWhatsAppMessage: send,
  getEffectiveWhatsAppCredentials: async (merchantId: string) => (state.connected ? { provider: 'wa', merchantId } : null),
}));

import { notifyMerchantOfEscalation } from './notifications.js';

const escalation = {
  merchantId: 'm1',
  customerName: 'Ada',
  customerPhone: '+61491570156',
  conversationId: 'c1',
  triggerMessage: 'I want to talk to a person',
  reason: 'human_request',
};

describe('notifyMerchantOfEscalation', () => {
  beforeEach(() => {
    state.merchant = { notification_phone: '+44 7911 123456' };
    state.connected = true;
    send.mockReset().mockResolvedValue({ success: true });
  });

  it("messages the notification phone from the store's own number, with a link to the conversation", async () => {
    expect(await notifyMerchantOfEscalation(escalation)).toBe(true);
    const [message, credentials] = send.mock.calls[0];
    expect(credentials.merchantId).toBe('m1');
    expect(message.to).toBe('+447911123456');
    expect(message.text).toContain('Ada (+61491570156)');
    expect(message.text).toContain('https://admin.shopify.com/store/my-store/apps/blackeagle/app/conversations/c1');
  });

  it('writes in Turkish to a Turkish number', async () => {
    state.merchant = { notification_phone: '+90 532 123 45 67' };
    await notifyMerchantOfEscalation(escalation);
    expect(send.mock.calls[0][0].text).toContain('bir müşteri sizi bekliyor');
  });

  it('never throws: no phone, no connection or a failed send is reported as not sent', async () => {
    state.merchant = {};
    expect(await notifyMerchantOfEscalation(escalation)).toBe(false);
    state.merchant = { notification_phone: '+447911123456' };
    state.connected = false;
    expect(await notifyMerchantOfEscalation(escalation)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    state.connected = true;
    send.mockResolvedValue({ success: false, error: 'cap' });
    expect(await notifyMerchantOfEscalation(escalation)).toBe(false);
  });
});
