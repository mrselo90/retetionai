import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  conversationStatus: 'ai',
  paid: true,
  allowance: null as { used: number; included: number } | null,
}));

function chain(table: string) {
  const c: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'update', 'insert', 'order', 'limit', 'in', 'not', 'gte']) {
    c[method] = () => c;
  }
  c.single = async () => {
    if (table === 'whatsapp_inbound_events') return { data: state.row, error: null };
    if (table === 'conversations') return { data: { conversation_status: state.conversationStatus }, error: null };
    return { data: null, error: null };
  };
  c.maybeSingle = async () => ({ data: null, error: null });
  c.then = (resolve: (value: unknown) => unknown) =>
    resolve({
      data:
        table === 'conversations' && state.conversationStatus === 'human'
          ? [{ id: 'c1', escalation_reason: null, updated_at: null }]
          : null,
      error: null,
    });
  return c;
}

vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: () => ({ from: (table: string) => chain(table) }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  withFirstContactAiDisclosure: async (_client: unknown, input: { message: string }) => input.message,
}));
vi.mock('./conversation.js', () => ({
  addMessageToConversation: vi.fn(),
  findUserByPhone: vi.fn(async () => ({ userId: 'u1' })),
  getConversationHistory: vi.fn(async () => []),
  getOrCreateConversation: vi.fn(async () => 'c1'),
  updateConversationState: vi.fn(),
}));
vi.mock('./aiAgent.js', () => ({ generateAIResponse: vi.fn() }));
vi.mock('./billing.js', () => ({ isSubscriptionPaid: vi.fn(async () => state.paid) }));
vi.mock('./merchantPlanFeatures.js', () => ({
  canMerchantUseAiVision: vi.fn(async () => false),
  recordMerchantPhotoAnalysis: vi.fn(),
  getMerchantChatAllowance: vi.fn(async () => state.allowance),
  isChatLimitReached: (a: { used: number; included: number } | null) => Boolean(a && a.used >= a.included),
}));
vi.mock('./aiVision.js', () => ({ analyzeCustomerImage: vi.fn() }));
vi.mock('./whatsapp.js', () => ({ getEffectiveWhatsAppCredentials: vi.fn(async () => ({ provider: 'whatsmeow' })) }));
vi.mock('./whatsappOutbox.js', () => ({ sendTrackedWhatsAppMessage: vi.fn() }));
vi.mock('./deliveryTemplateService.js', () => ({
  findPendingTemplateEvent: vi.fn(async () => null),
  handleDeliveryTemplateReply: vi.fn(),
}));
vi.mock('./customerOptOut.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./customerOptOut.js')>()),
  recordCustomerOptOut: vi.fn(),
}));

import { generateAIResponse } from './aiAgent.js';
import { recordCustomerOptOut } from './customerOptOut.js';
import { sendTrackedWhatsAppMessage } from './whatsappOutbox.js';
import { processWhatsAppInboundEvent } from './whatsappInboundProcessor.js';

function inbound(text: string) {
  state.row = {
    id: 'in1',
    merchant_id: 'm1',
    provider: 'whatsmeow',
    from_phone: '+61491570156',
    message_type: 'text',
    message_text: text,
    status: 'queued',
    attempts: 0,
  };
}

describe('a STOP takes effect on every path', () => {
  beforeEach(() => {
    state.conversationStatus = 'ai';
    state.paid = true;
    state.allowance = null;
    vi.mocked(recordCustomerOptOut).mockReset();
    vi.mocked(generateAIResponse).mockReset();
    vi.mocked(sendTrackedWhatsAppMessage).mockReset().mockResolvedValue({ success: true } as never);
  });

  it('while a person handles the conversation', async () => {
    state.conversationStatus = 'human';
    inbound('STOP');
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'processed_human_mode_no_ai' });
    expect(recordCustomerOptOut).toHaveBeenCalledWith(expect.anything(), {
      merchantId: 'm1',
      userId: 'u1',
      source: 'keyword',
    });
  });

  it('when the AI fails', async () => {
    inbound('Durdur');
    vi.mocked(generateAIResponse).mockRejectedValue(new Error('model down'));
    await processWhatsAppInboundEvent('in1');
    expect(recordCustomerOptOut).toHaveBeenCalledTimes(1);
  });

  it('when the AI recognises one in a sentence and the confirmation fails to send', async () => {
    inbound('please never message me again');
    vi.mocked(generateAIResponse).mockResolvedValue({ intent: 'opt_out', response: 'Done.' } as never);
    vi.mocked(sendTrackedWhatsAppMessage).mockResolvedValue({ success: false, error: 'bridge down' } as never);
    expect(await processWhatsAppInboundEvent('in1')).toMatchObject({ result: 'failed_ai_send' });
    expect(recordCustomerOptOut).toHaveBeenCalledWith(expect.anything(), {
      merchantId: 'm1',
      userId: 'u1',
      source: 'ai_intent',
    });
  });

  it('before the store has a plan, and no AI reply is made', async () => {
    state.paid = false;
    inbound('STOP');
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'ignored_no_plan' });
    expect(recordCustomerOptOut).toHaveBeenCalledTimes(1);
    expect(generateAIResponse).not.toHaveBeenCalled();
  });

  it('not for an ordinary question', async () => {
    inbound('How do I use the serum?');
    vi.mocked(generateAIResponse).mockResolvedValue({ intent: 'question', response: 'Two drops.' } as never);
    await processWhatsAppInboundEvent('in1');
    expect(recordCustomerOptOut).not.toHaveBeenCalled();
  });
});

describe('the monthly AI chat cap', () => {
  beforeEach(() => {
    state.conversationStatus = 'ai';
    state.paid = true;
    vi.mocked(generateAIResponse).mockReset();
    vi.mocked(sendTrackedWhatsAppMessage).mockReset().mockResolvedValue({ success: true } as never);
  });

  it('hands the customer to the store team once the chats are used up', async () => {
    state.allowance = { used: 150, included: 150 };
    inbound('How do I use the serum?');
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'processed_chat_limit_handoff' });
    expect(generateAIResponse).not.toHaveBeenCalled();
    expect(sendTrackedWhatsAppMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageKind: 'limit_handoff', text: expect.stringContaining('get back to you') })
    );
  });

  it("answers with the AI while chats are left, or when the allowance can't be read", async () => {
    vi.mocked(generateAIResponse).mockResolvedValue({ intent: 'question', response: 'Two drops.' } as never);
    state.allowance = { used: 149, included: 150 };
    inbound('How do I use the serum?');
    await processWhatsAppInboundEvent('in1');
    state.allowance = null;
    await processWhatsAppInboundEvent('in1');
    expect(generateAIResponse).toHaveBeenCalledTimes(2);
  });
});
