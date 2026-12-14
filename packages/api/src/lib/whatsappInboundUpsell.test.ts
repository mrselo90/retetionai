import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  withFirstContactAiDisclosure: async (_client: unknown, input: { message: string }) => input.message,
}));
vi.mock('./conversation.js', () => ({}));
vi.mock('./aiAgent.js', () => ({ generateAIResponse: vi.fn() }));
vi.mock('./merchantPlanFeatures.js', () => ({
  canMerchantUseAiVision: vi.fn(),
  recordMerchantPhotoAnalysis: vi.fn(),
  getMerchantChatAllowance: vi.fn(async () => null),
  isChatLimitReached: vi.fn(() => false),
}));
vi.mock('./aiVision.js', () => ({ analyzeCustomerImage: vi.fn() }));
vi.mock('./whatsapp.js', () => ({ getEffectiveWhatsAppCredentials: vi.fn() }));
vi.mock('./whatsappOutbox.js', () => ({ sendTrackedWhatsAppMessage: vi.fn() }));
vi.mock('./deliveryTemplateService.js', () => ({
  findPendingTemplateEvent: vi.fn(),
  handleDeliveryTemplateReply: vi.fn(),
}));
vi.mock('./customerOptOut.js', () => ({ isOptOutKeyword: vi.fn(), recordCustomerOptOut: vi.fn() }));

import { logger } from '@recete/shared';
import { recordUpsellSent } from './whatsappInboundProcessor.js';

function clientWithInsertResult(result: { error: unknown }) {
  const insert = vi.fn(async () => result);
  const from = vi.fn(() => ({ insert }));
  return { client: { from } as never, from, insert };
}

describe('recordUpsellSent', () => {
  beforeEach(() => vi.clearAllMocks());

  it('stores the merchant_id the upsell dedupe and migration 037 need', async () => {
    const { client, from, insert } = clientWithInsertResult({ error: null });

    const ok = await recordUpsellSent(client, { merchantId: 'm1', userId: 'u1', orderId: 'o1' });

    expect(ok).toBe(true);
    expect(from).toHaveBeenCalledWith('scheduled_tasks');
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        merchant_id: 'm1',
        user_id: 'u1',
        order_id: 'o1',
        task_type: 'upsell',
        status: 'completed',
      })
    );
  });

  it('reports a failed insert instead of ignoring it', async () => {
    const { client } = clientWithInsertResult({ error: { message: 'null value in column "merchant_id"' } });

    const ok = await recordUpsellSent(client, { merchantId: 'm1', userId: 'u1', orderId: null });

    expect(ok).toBe(false);
    expect(logger.error).toHaveBeenCalled();
  });
});
