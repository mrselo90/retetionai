import { beforeEach, describe, expect, it, vi } from 'vitest';

// Retries of an inbound message (the queue retrying a 5xx, the sweeper
// re-queueing a stuck event) must never answer twice or pay for a second LLM
// answer.

const state = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  outbound: [] as Array<Record<string, unknown>>,
  inboundUpdates: [] as Array<Record<string, unknown>>,
  conversationUpdates: [] as Array<Record<string, unknown>>,
  humanThreads: [] as Array<Record<string, unknown>>,
}));

function chain(table: string) {
  const c: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'insert', 'order', 'limit', 'in', 'not', 'gte']) {
    c[method] = () => c;
  }
  c.update = (patch: Record<string, unknown>) => {
    if (table === 'whatsapp_inbound_events') state.inboundUpdates.push(patch);
    if (table === 'conversations') state.conversationUpdates.push(patch);
    return c;
  };
  c.single = async () => {
    if (table === 'whatsapp_inbound_events') return { data: state.row, error: null };
    if (table === 'conversations') return { data: { conversation_status: 'ai' }, error: null };
    return { data: null, error: null };
  };
  c.maybeSingle = async () => ({ data: null, error: null });
  c.then = (resolve: (value: unknown) => unknown) =>
    resolve({
      data: table === 'whatsapp_outbound_events' ? state.outbound : table === 'conversations' ? state.humanThreads : null,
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
vi.mock('./billing.js', () => ({ isSubscriptionPaid: vi.fn(async () => true) }));
vi.mock('./merchantPlanFeatures.js', () => ({
  canMerchantUseAiVision: vi.fn(async () => false),
  recordMerchantPhotoAnalysis: vi.fn(),
  getMerchantChatAllowance: vi.fn(async () => null),
  isChatLimitReached: () => false,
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
import { addMessageToConversation, getConversationHistory } from './conversation.js';
import { recordCustomerOptOut } from './customerOptOut.js';
import { getEffectiveWhatsAppCredentials } from './whatsapp.js';
import { sendTrackedWhatsAppMessage } from './whatsappOutbox.js';
import { processWhatsAppInboundEvent } from './whatsappInboundProcessor.js';

function inbound(attempts: number, message: Record<string, unknown> = {}) {
  state.row = {
    id: 'in1',
    merchant_id: 'm1',
    provider: 'whatsmeow',
    from_phone: '+905321234567',
    message_type: 'text',
    message_text: 'How do I use the serum?',
    status: 'failed',
    attempts,
    ...message,
  };
}

describe('inbound retries', () => {
  beforeEach(() => {
    state.outbound = [];
    state.inboundUpdates = [];
    state.conversationUpdates = [];
    state.humanThreads = [];
    vi.mocked(recordCustomerOptOut).mockReset();
    vi.mocked(generateAIResponse).mockReset();
    vi.mocked(addMessageToConversation).mockReset();
    vi.mocked(getConversationHistory).mockReset().mockResolvedValue([]);
    vi.mocked(sendTrackedWhatsAppMessage).mockReset().mockResolvedValue({ success: true } as never);
    vi.mocked(getEffectiveWhatsAppCredentials).mockReset().mockResolvedValue({ provider: 'whatsmeow' } as never);
  });

  it('asks for a retry when the send failure is retryable', async () => {
    inbound(0);
    vi.mocked(generateAIResponse).mockResolvedValue({ intent: 'question', response: 'Two drops.' } as never);
    vi.mocked(sendTrackedWhatsAppMessage).mockResolvedValue({ success: false, error: 'not_connected', retryable: true } as never);
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'failed_ai_send', retry: true });
  });

  it('asks for a retry while the line is not connected', async () => {
    inbound(0);
    vi.mocked(getEffectiveWhatsAppCredentials).mockResolvedValue(null);
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'failed_missing_credentials', retry: true });
  });

  it('does nothing more when the reply already went out', async () => {
    inbound(1);
    state.outbound = [{ id: 'o1', message_kind: 'ai_primary', status: 'sent', message_text: 'Two drops.' }];
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'already_replied' });
    expect(generateAIResponse).not.toHaveBeenCalled();
    expect(sendTrackedWhatsAppMessage).not.toHaveBeenCalled();
    expect(state.inboundUpdates.at(-1)).toMatchObject({ status: 'processed' });
  });

  it('resends the recorded answer instead of asking the LLM again', async () => {
    inbound(1);
    state.outbound = [
      {
        id: 'o1',
        message_kind: 'ai_primary',
        status: 'failed',
        message_text: 'Two drops.',
        conversation_id: 'c1',
        user_id: 'u1',
        to_phone: '+905321234567',
        preview_url: false,
      },
    ];
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'processed_replayed_reply' });
    expect(generateAIResponse).not.toHaveBeenCalled();
    expect(sendTrackedWhatsAppMessage).toHaveBeenCalledWith(
      expect.objectContaining({ inboundEventId: 'in1', messageKind: 'ai_primary', text: 'Two drops.' })
    );
    expect(addMessageToConversation).toHaveBeenCalledWith('c1', 'assistant', 'Two drops.');
  });

  it('does not add the customer message to the conversation twice on a replay', async () => {
    inbound(1);
    vi.mocked(getConversationHistory).mockResolvedValue([
      { role: 'user', content: 'How do I use the serum?', timestamp: '2026-12-17T10:00:00Z' },
    ] as never);
    vi.mocked(generateAIResponse).mockResolvedValue({ intent: 'question', response: 'Two drops.' } as never);
    await processWhatsAppInboundEvent('in1');
    expect(addMessageToConversation).not.toHaveBeenCalledWith('c1', 'user', expect.anything());
    expect(addMessageToConversation).toHaveBeenCalledWith('c1', 'assistant', 'Two drops.');
  });
});

const question = { intent: 'question', response: 'Two drops.' };
const takenOver = (reason: string) => [
  { id: 'c1', escalation_reason: reason, updated_at: new Date().toISOString() },
];

describe('while the WhatsApp line is down', () => {
  beforeEach(() => {
    vi.mocked(getEffectiveWhatsAppCredentials).mockReset().mockResolvedValue(null);
  });

  it('still stores the message and the STOP, and leaves the event for the sweep', async () => {
    inbound(0, { message_text: 'STOP' });
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'failed_missing_credentials', retry: true });
    expect(addMessageToConversation).toHaveBeenCalledWith('c1', 'user', 'STOP');
    expect(recordCustomerOptOut).toHaveBeenCalledTimes(1);
    expect(state.inboundUpdates.at(-1)).toMatchObject({ status: 'failed', processed_at: null });
  });
});

describe('failures', () => {
  beforeEach(() => {
    vi.mocked(getEffectiveWhatsAppCredentials).mockReset().mockResolvedValue({ provider: 'whatsmeow' } as never);
  });

  it('retries when the STOP could not be stored', async () => {
    inbound(0, { message_text: 'STOP' });
    vi.mocked(recordCustomerOptOut).mockRejectedValueOnce(new Error('timeout'));
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'failed_unhandled', retry: true });
  });

  it('closes an event that can never be answered, so the sweep leaves it alone', async () => {
    inbound(0);
    vi.mocked(generateAIResponse).mockResolvedValue(question as never);
    vi.mocked(sendTrackedWhatsAppMessage).mockResolvedValue({ success: false, error: 'not_on_whatsapp', retryable: false } as never);
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'failed_ai_send', retry: false });
    expect(state.inboundUpdates.at(-1)).toMatchObject({ status: 'failed', processed_at: expect.any(String) });
  });
});

describe('a person taking over', () => {
  beforeEach(() => {
    state.humanThreads = [];
    vi.mocked(sendTrackedWhatsAppMessage).mockReset().mockResolvedValue({ success: true } as never);
    vi.mocked(getEffectiveWhatsAppCredentials).mockReset().mockResolvedValue({ provider: 'whatsmeow' } as never);
  });

  it('holds back an answer that was being written meanwhile', async () => {
    inbound(0);
    vi.mocked(generateAIResponse).mockImplementation(async () => {
      state.humanThreads = takenOver('merchant_reply');
      return question as never;
    });
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'processed_merchant_took_over' });
    expect(sendTrackedWhatsAppMessage).not.toHaveBeenCalled();
  });

  it("still sends the assistant's own hand-over message", async () => {
    inbound(0);
    vi.mocked(generateAIResponse).mockImplementation(async () => {
      state.humanThreads = takenOver('medical_advice');
      return { ...question, requiresHuman: true } as never;
    });
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'processed_ai_sent' });
    expect(sendTrackedWhatsAppMessage).toHaveBeenCalledTimes(1);
  });

  it("in another order's thread also counts, and this thread waits for the team", async () => {
    inbound(0);
    state.conversationUpdates = [];
    vi.mocked(generateAIResponse).mockReset();
    state.humanThreads = [{ ...takenOver('merchant_reply')[0], id: 'older-order' }];
    expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'processed_human_mode_no_ai' });
    expect(generateAIResponse).not.toHaveBeenCalled();
    expect(state.conversationUpdates).toContainEqual(expect.objectContaining({ conversation_status: 'human' }));
  });
});

it('keeps a photo in the conversation on a plan without AI vision', async () => {
  vi.mocked(addMessageToConversation).mockReset();
  state.humanThreads = [];
  inbound(0, { message_type: 'image', message_text: 'Is this right?' });
  expect(await processWhatsAppInboundEvent('in1')).toEqual({ result: 'ignored_image_plan_blocked' });
  expect(addMessageToConversation).toHaveBeenCalledWith('c1', 'user', '[Customer image] Is this right?');
});
