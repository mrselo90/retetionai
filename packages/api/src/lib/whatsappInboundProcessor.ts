import { getSupabaseServiceClient, logger, withFirstContactAiDisclosure } from '@recete/shared';
import { detectLanguage, type SupportedLanguage } from './i18n.js';
import {
  addMessageToConversation,
  findUserByPhone,
  getConversationHistory,
  getOrCreateConversation,
  updateConversationState,
} from './conversation.js';
import { generateAIResponse } from './aiAgent.js';
import {
  canMerchantUseAiVision,
  getMerchantChatAllowance,
  isChatLimitReached,
  recordMerchantPhotoAnalysis,
} from './merchantPlanFeatures.js';
import { analyzeCustomerImage } from './aiVision.js';
import { getEffectiveWhatsAppCredentials, type WhatsAppWebhookMessage } from './whatsapp.js';
import { sendTrackedWhatsAppMessage } from './whatsappOutbox.js';
import { isOptOutKeyword, recordCustomerOptOut } from './customerOptOut.js';
import { isSubscriptionPaid } from './billing.js';
import { getHumanThreads, humanHandling, merchantTookOver } from './humanTakeover.js';
import {
  findPendingTemplateEvent,
  handleDeliveryTemplateReply,
} from './deliveryTemplateService.js';

type InboundStatus = 'received' | 'queued' | 'processing' | 'processed' | 'failed' | 'ignored';

type InboundEventRow = {
  id: string;
  merchant_id: string;
  provider: string;
  from_phone: string;
  phone_number_id?: string | null;
  message_type: string;
  message_text?: string | null;
  payload?: {
    message?: WhatsAppWebhookMessage;
  } | null;
  status: InboundStatus;
  attempts: number;
};

async function setInboundStatus(
  inboundEventId: string,
  status: InboundStatus,
  patch?: Partial<{
    last_error: string | null;
    queued_at: string | null;
    processing_started_at: string | null;
    processed_at: string | null;
    failed_at: string | null;
    attempts: number;
  }>
) {
  const serviceClient = getSupabaseServiceClient();
  const nowIso = new Date().toISOString();
  const payload: Record<string, unknown> = {
    status,
    updated_at: nowIso,
    ...patch,
  };
  if (status === 'processed' && payload.processed_at === undefined) payload.processed_at = nowIso;
  if (status === 'failed' && payload.failed_at === undefined) payload.failed_at = nowIso;
  if (status === 'processing' && payload.processing_started_at === undefined)
    payload.processing_started_at = nowIso;
  await serviceClient.from('whatsapp_inbound_events').update(payload).eq('id', inboundEventId);
}

/**
 * Mark the event failed. processed_at says whether that is final: the
 * maintenance sweep (packages/workers sweepers.ts) queues failed events again
 * for a day while it is empty, so a line that stays down longer than the
 * queue's own retries no longer loses the customer's message.
 */
async function failInbound(inboundEventId: string, lastError: string, retry: boolean) {
  await setInboundStatus(inboundEventId, 'failed', {
    last_error: lastError,
    processed_at: retry ? null : new Date().toISOString(),
  });
}

async function failMissingCredentials(inboundEventId: string): Promise<InboundProcessResult> {
  // The line is down or reconnecting: try again later.
  await failInbound(inboundEventId, 'WhatsApp credentials not configured', true);
  return { result: 'failed_missing_credentials', retry: true };
}

/** The thread waits for the store's team; the assistant stays out of it. */
async function handToTeam(conversationId: string) {
  const { error } = await getSupabaseServiceClient()
    .from('conversations')
    .update({
      escalation_status: 'pending',
      escalation_requested_at: new Date().toISOString(),
      conversation_status: 'human',
    })
    .eq('id', conversationId);
  if (error) logger.error({ error, conversationId }, 'Failed to hand the conversation to the team');
}

// Fixed replies, in the language of the customer's message. They used to look
// for Turkish letters only, so a Hungarian "Köszönöm" got a Turkish reply and
// everything else English.
const UNKNOWN_SENDER_REPLY: Record<SupportedLanguage, string> = {
  tr: 'Merhaba! Size nasıl yardımcı olabilirim? Lütfen sipariş numaranızı paylaşın.',
  en: 'Hello! How can I help you? Please share your order number.',
  hu: 'Üdvözöljük! Miben segíthetünk? Kérjük, adja meg a rendelésszámát.',
  de: 'Hallo! Wie können wir Ihnen helfen? Bitte teilen Sie uns Ihre Bestellnummer mit.',
  el: 'Γεια σας! Πώς μπορούμε να σας βοηθήσουμε; Παρακαλούμε στείλτε μας τον αριθμό της παραγγελίας σας.',
};

// Sent when the plan's monthly AI chats are used up; the thread goes to the
// store's manual queue.
const TEAM_WILL_REPLY: Record<SupportedLanguage, string> = {
  tr: 'Mesajınızı aldık. Mağaza ekibimiz en kısa sürede size dönecek.',
  en: 'Thanks, we got your message. Someone from the store will get back to you shortly.',
  hu: 'Köszönjük, megkaptuk az üzenetét. Az üzlet munkatársa hamarosan válaszol Önnek.',
  de: 'Danke, wir haben Ihre Nachricht erhalten. Jemand aus dem Shop meldet sich in Kürze bei Ihnen.',
  el: 'Ευχαριστούμε, λάβαμε το μήνυμά σας. Κάποιος από το κατάστημα θα σας απαντήσει σύντομα.',
};

const AI_UNAVAILABLE_REPLY: Record<SupportedLanguage, string> = {
  tr: 'Şu an size yardımcı olamıyorum. Lütfen kısa süre sonra tekrar deneyin.',
  en: 'I am unable to assist you at the moment. Please try again shortly.',
  hu: 'Jelenleg nem tudok segíteni. Kérjük, próbálja újra egy kicsit később.',
  de: 'Ich kann Ihnen gerade nicht weiterhelfen. Bitte versuchen Sie es in Kürze erneut.',
  el: 'Αυτή τη στιγμή δεν μπορώ να σας βοηθήσω. Παρακαλούμε δοκιμάστε ξανά σε λίγο.',
};

/**
 * Record a sent upsell as a completed scheduled task; the upsell dedupe reads
 * these rows. merchant_id is required since migration 037 — without it the
 * insert failed silently and the same customer could be upsold again.
 * The message is already out, so a failed insert is logged, not thrown.
 */
export async function recordUpsellSent(
  serviceClient: ReturnType<typeof getSupabaseServiceClient>,
  input: { merchantId: string; userId: string; orderId: string | null }
): Promise<boolean> {
  const { error } = await serviceClient.from('scheduled_tasks').insert({
    merchant_id: input.merchantId,
    user_id: input.userId,
    order_id: input.orderId,
    task_type: 'upsell',
    execute_at: new Date().toISOString(),
    status: 'completed',
  });
  if (error) {
    logger.error(
      { error, merchantId: input.merchantId, userId: input.userId },
      'Failed to record sent upsell; upsell dedupe will not see it'
    );
    return false;
  }
  return true;
}

export function buildUnknownUserMessage(input: string): string {
  return UNKNOWN_SENDER_REPLY[detectLanguage(input)] ?? UNKNOWN_SENDER_REPLY.en;
}

export function buildAiFallbackMessage(input: string): string {
  return AI_UNAVAILABLE_REPLY[detectLanguage(input)] ?? AI_UNAVAILABLE_REPLY.en;
}

function buildInboundConversationMessage(inbound: InboundEventRow, fallbackText: string) {
  if (inbound.message_type !== 'image') {
    return fallbackText;
  }

  const caption = inbound.payload?.message?.image?.caption || fallbackText;
  return caption ? `[Customer image] ${caption}` : '[Customer image received with no caption]';
}

/**
 * `retry` asks the caller to answer 5xx so the queue tries again: the failure
 * may clear on its own (the line reconnecting, the worker restarting).
 */
export type InboundProcessResult = { result: string; retry?: boolean };

// Kinds that are the answer to the customer's message (an upsell is extra).
const REPLY_KINDS = ['ai_primary', 'ai_fallback', 'limit_handoff', 'unknown_user_default'] as const;
type ReplyKind = (typeof REPLY_KINDS)[number];

type RecordedReply = {
  id: string;
  message_kind: string;
  status: 'pending' | 'sent' | 'failed';
  message_text: string;
  conversation_id: string | null;
  user_id: string | null;
  to_phone: string;
  preview_url: boolean | null;
};

/**
 * A retry, or the sweeper re-queueing a stuck event, must not answer the
 * customer twice nor pay for a second LLM answer. When an earlier run already
 * recorded the reply (whatsapp_outbound_events, keyed by inbound event and
 * kind): sent -> finish; not sent -> send that same text again. Null when
 * nothing was recorded, so processing starts from the top.
 */
async function replayRecordedReply(
  inbound: InboundEventRow
): Promise<InboundProcessResult | null> {
  const serviceClient = getSupabaseServiceClient();
  const { data, error } = await serviceClient
    .from('whatsapp_outbound_events')
    .select('id, message_kind, status, message_text, conversation_id, user_id, to_phone, preview_url')
    .eq('merchant_id', inbound.merchant_id)
    .eq('inbound_event_id', inbound.id);
  if (error) throw new Error(`Failed to read the recorded reply: ${error.message}`);
  if (!data || data.length === 0) return null;

  const rows = data as RecordedReply[];
  if (rows.some((r) => r.status === 'sent' && r.message_kind !== 'ai_upsell')) {
    await setInboundStatus(inbound.id, 'processed', {
      last_error: null,
      processed_at: new Date().toISOString(),
    });
    return { result: 'already_replied' };
  }

  const pending = REPLY_KINDS.map((kind) => rows.find((r) => r.message_kind === kind)).find(
    (r): r is RecordedReply => Boolean(r)
  );
  if (!pending) return null;

  // The merchant may have answered since: the late reply would talk over them.
  if (pending.conversation_id && pending.user_id) {
    const threads = await getHumanThreads(serviceClient, {
      merchantId: inbound.merchant_id,
      userId: pending.user_id,
    });
    if (merchantTookOver(threads, pending.conversation_id)) {
      await setInboundStatus(inbound.id, 'processed', { last_error: null });
      return { result: 'processed_merchant_took_over' };
    }
  }

  const credentials = await getEffectiveWhatsAppCredentials(inbound.merchant_id);
  if (!credentials) return failMissingCredentials(inbound.id);

  const resend = await sendTrackedWhatsAppMessage({
    merchantId: inbound.merchant_id,
    inboundEventId: inbound.id,
    conversationId: pending.conversation_id ?? undefined,
    userId: pending.user_id ?? undefined,
    to: pending.to_phone,
    text: pending.message_text,
    previewUrl: Boolean(pending.preview_url),
    messageKind: pending.message_kind as ReplyKind,
    credentials,
  });
  if (!resend.success) {
    const retry = resend.retryable !== false;
    await failInbound(inbound.id, resend.error || 'Failed to resend the recorded reply', retry);
    return { result: 'failed_replay_send', retry };
  }

  if (pending.conversation_id) {
    await addMessageToConversation(pending.conversation_id, 'assistant', pending.message_text);
    if (pending.message_kind === 'ai_fallback') {
      await handToTeam(pending.conversation_id);
    }
  }
  await setInboundStatus(inbound.id, 'processed', {
    last_error: null,
    processed_at: new Date().toISOString(),
  });
  return { result: 'processed_replayed_reply' };
}

/** Whether a replayed event's message is already in the conversation. */
async function alreadyInConversation(conversationId: string, content: string): Promise<boolean> {
  const history = await getConversationHistory(conversationId);
  return history.slice(-20).some((m) => m.role === 'user' && m.content === content);
}

export async function processWhatsAppInboundEvent(
  inboundEventId: string,
  expectedMerchantId?: string
): Promise<InboundProcessResult> {
  const serviceClient = getSupabaseServiceClient();
  const { data: row, error } = await serviceClient
    .from('whatsapp_inbound_events')
    .select(
      'id, merchant_id, provider, from_phone, phone_number_id, message_type, message_text, payload, status, attempts'
    )
    .eq('id', inboundEventId)
    .single();

  if (error || !row) {
    throw new Error(`Inbound event not found: ${inboundEventId}`);
  }

  const inbound = row as InboundEventRow;
  if (expectedMerchantId && inbound.merchant_id !== expectedMerchantId) {
    throw new Error('Inbound event merchant mismatch');
  }

  if (inbound.status === 'processed' || inbound.status === 'ignored') {
    return { result: 'already_finalized' };
  }

  const isReplay = (inbound.attempts || 0) > 0;
  // Counted before a replay too: the sweep gives up on the attempt count.
  await setInboundStatus(inbound.id, 'processing', {
    attempts: (inbound.attempts || 0) + 1,
    processing_started_at: new Date().toISOString(),
    last_error: null,
    failed_at: null,
  });

  try {
    if (isReplay) {
      const replayed = await replayRecordedReply(inbound);
      if (replayed) return replayed;
    }

    const messageText = (inbound.message_text || '').trim();
    const merchantId = inbound.merchant_id;
    const phone = inbound.from_phone;
    const isImageMessage = inbound.message_type === 'image';
    const userMessageForConversation = buildInboundConversationMessage(inbound, messageText);

    if (!isImageMessage && (inbound.message_type !== 'text' || !messageText)) {
      await setInboundStatus(inbound.id, 'ignored', {
        last_error: null,
        processed_at: new Date().toISOString(),
      });
      return { result: 'ignored_non_text_or_empty' };
    }

    const user = await findUserByPhone(phone, merchantId);
    // A linked-device number is the owner's own WhatsApp, so an unknown sender
    // is usually a friend or supplier, not a customer: never auto-reply there.
    // (waWorker.ts already drops these; this holds if one gets through.)
    if (!user && inbound.provider === 'whatsmeow') {
      await setInboundStatus(inbound.id, 'ignored', {
        last_error: null,
        processed_at: new Date().toISOString(),
      });
      return { result: 'ignored_unknown_sender_linked_device' };
    }
    if (!user) {
      const credentials = await getEffectiveWhatsAppCredentials(merchantId);
      if (!credentials) return failMissingCredentials(inbound.id);
      const defaultText = buildUnknownUserMessage(userMessageForConversation);
      const sendResult = await sendTrackedWhatsAppMessage({
        merchantId,
        inboundEventId: inbound.id,
        to: phone,
        text: defaultText,
        previewUrl: false,
        messageKind: 'unknown_user_default',
        credentials,
      });

      if (sendResult.success) {
        await setInboundStatus(inbound.id, 'processed', {
          last_error: null,
          processed_at: new Date().toISOString(),
        });
        return { result: 'processed_unknown_user_default_sent' };
      }

      const retry = sendResult.retryable === true;
      await failInbound(inbound.id, sendResult.error || 'Failed to send default unknown-user reply', retry);
      return { result: 'failed_unknown_user_default_send', retry };
    }

    const { data: latestOrder, error: latestOrderError } = await serviceClient
      .from('orders')
      .select('id')
      .eq('user_id', user.userId)
      .eq('merchant_id', merchantId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    // Read as "no order", the message would open a second thread.
    if (latestOrderError) throw new Error(`Failed to read the latest order: ${latestOrderError.message}`);

    const orderId = latestOrder?.id as string | undefined;
    const conversationId = await getOrCreateConversation(user.userId, orderId, merchantId);
    // The assistant's first message to this customer says it is an AI
    // (@recete/shared aiDisclosure.ts), in the reply's language.
    const firstContactText = (text: string) =>
      withFirstContactAiDisclosure(serviceClient, { userId: user.userId, message: text, language: detectLanguage(text) });

    if (!isReplay || !(await alreadyInConversation(conversationId, userMessageForConversation))) {
      await addMessageToConversation(conversationId, 'user', userMessageForConversation);
    }

    // A STOP takes effect here, before any branch: it used to be saved only
    // after the AI had replied, so in human mode, or when the AI or the send
    // failed, the customer stayed subscribed and the check-ins still went out.
    // The message and the STOP are stored whether or not the line is up now.
    const keywordOptOut = !isImageMessage && isOptOutKeyword(messageText);
    if (keywordOptOut) {
      await recordCustomerOptOut(serviceClient, { merchantId, userId: user.userId, source: 'keyword' });
    }

    // No AI replies (and no AI cost) before the store has an approved plan.
    // The opt-out above still counts.
    if (!(await isSubscriptionPaid(merchantId))) {
      await setInboundStatus(inbound.id, 'ignored', {
        last_error: 'No approved plan',
        processed_at: new Date().toISOString(),
      });
      return { result: 'ignored_no_plan' };
    }

    if (isImageMessage && !(await canMerchantUseAiVision(merchantId))) {
      await setInboundStatus(inbound.id, 'ignored', {
        last_error: 'Image received on a plan or shop setting without AI vision access',
        processed_at: new Date().toISOString(),
      });
      return { result: 'ignored_image_plan_blocked' };
    }

    const credentials = await getEffectiveWhatsAppCredentials(merchantId);
    if (!credentials) return failMissingCredentials(inbound.id);

    // Intercept: check if this is a reply to a delivery template quick-reply
    if (!isImageMessage && messageText) {
      const pendingTemplate = await findPendingTemplateEvent(user.userId, merchantId);
      if (pendingTemplate) {
        const replyResult = await handleDeliveryTemplateReply({
          templateEvent: pendingTemplate,
          messageText,
          conversationId,
          credentials,
          inboundEventId: inbound.id,
        });

        if (replyResult.handled) {
          await setInboundStatus(inbound.id, 'processed', {
            last_error: null,
            processed_at: new Date().toISOString(),
          });
          return { result: `processed_delivery_template_${replyResult.action}` };
        }
        // Not a recognized quick reply — fall through to normal AI flow
      }
    }

    const handling = humanHandling(
      await getHumanThreads(serviceClient, { merchantId, userId: user.userId }),
      conversationId
    );
    if (handling) {
      // This message is in a thread of its own: show the team it waits there.
      if (handling === 'other_thread') await handToTeam(conversationId);
      await setInboundStatus(inbound.id, 'processed', {
        last_error: null,
        processed_at: new Date().toISOString(),
      });
      return { result: 'processed_human_mode_no_ai' };
    }

    // The plan's monthly AI chats are used up: one short "the team will reply"
    // message, and the thread goes to the manual queue (later messages then
    // stop at the human-mode check above).
    if (isChatLimitReached(await getMerchantChatAllowance(merchantId))) {
      const handoffText = await firstContactText(
        TEAM_WILL_REPLY[detectLanguage(userMessageForConversation)] ?? TEAM_WILL_REPLY.en
      );
      const handoffSend = await sendTrackedWhatsAppMessage({
        merchantId,
        inboundEventId: inbound.id,
        conversationId,
        userId: user.userId,
        to: phone,
        text: handoffText,
        previewUrl: false,
        messageKind: 'limit_handoff',
        credentials,
      });
      if (handoffSend.success) {
        await addMessageToConversation(conversationId, 'assistant', handoffText);
      }
      await handToTeam(conversationId);
      await setInboundStatus(inbound.id, 'processed', {
        last_error: null,
        processed_at: new Date().toISOString(),
      });
      return { result: 'processed_chat_limit_handoff' };
    }

    // An answer takes seconds to write. Asked again right before each send: the
    // merchant may have replied to the customer in the meantime.
    const merchantSteppedIn = async (): Promise<InboundProcessResult | null> => {
      const threads = await getHumanThreads(serviceClient, { merchantId, userId: user.userId });
      if (!merchantTookOver(threads, conversationId)) return null;
      await setInboundStatus(inbound.id, 'processed', { last_error: null });
      return { result: 'processed_merchant_took_over' };
    };

    if (isImageMessage) {
      let merchantName: string | null = null;
      try {
        const { data: merchantRecord } = await serviceClient
          .from('merchants')
          .select('name')
          .eq('id', merchantId)
          .maybeSingle();
        merchantName = (merchantRecord as { name?: string } | null)?.name || null;
      } catch {
        merchantName = null;
      }

      let visionReply: string;
      try {
        visionReply = await analyzeCustomerImage({
          merchantId,
          merchantName,
          message: inbound.payload?.message || {
            from: phone,
            messageId: inbound.id,
            timestamp: new Date().toISOString(),
            text: messageText || undefined,
            type: 'image',
          },
          credentials,
        });
      } catch (visionError) {
        logger.error(
          { visionError, conversationId, merchantId, inboundEventId: inbound.id },
          'AI vision generation failed'
        );
        const steppedIn = await merchantSteppedIn();
        if (steppedIn) return steppedIn;
        const fallbackText = await firstContactText(buildAiFallbackMessage(userMessageForConversation));
        const fallbackSend = await sendTrackedWhatsAppMessage({
          merchantId,
          inboundEventId: inbound.id,
          conversationId,
          userId: user.userId,
          to: phone,
          text: fallbackText,
          previewUrl: false,
          messageKind: 'ai_fallback',
          credentials,
        });

        if (fallbackSend.success) {
          await addMessageToConversation(conversationId, 'assistant', fallbackText);
          // Like a failed text answer: nobody has looked at the photo yet.
          await handToTeam(conversationId);
          await setInboundStatus(inbound.id, 'processed', {
            last_error: null,
            processed_at: new Date().toISOString(),
          });
          return { result: 'processed_image_fallback_sent' };
        }

        const retry = fallbackSend.retryable === true;
        await failInbound(
          inbound.id,
          fallbackSend.error || 'Vision analysis failed and fallback message send failed',
          retry
        );
        return { result: 'failed_image_ai_and_fallback', retry };
      }

      const steppedIn = await merchantSteppedIn();
      if (steppedIn) return steppedIn;
      visionReply = await firstContactText(visionReply);
      const primarySend = await sendTrackedWhatsAppMessage({
        merchantId,
        inboundEventId: inbound.id,
        conversationId,
        userId: user.userId,
        to: phone,
        text: visionReply,
        previewUrl: false,
        messageKind: 'ai_primary',
        credentials,
      });

      if (!primarySend.success) {
        const retry = primarySend.retryable === true;
        await failInbound(inbound.id, primarySend.error || 'Failed to send AI vision response', retry);
        return { result: 'failed_image_ai_send', retry };
      }

      await addMessageToConversation(conversationId, 'assistant', visionReply);
      void recordMerchantPhotoAnalysis({
        merchantId,
        externalEventId: inbound.id,
        description: 'Customer photo analyzed with AI vision',
      }).catch((usageError) => {
        logger.error(
          { usageError, merchantId, inboundEventId: inbound.id },
          'Failed to report AI vision photo usage to Shopify shell'
        );
      });

      await setInboundStatus(inbound.id, 'processed', {
        last_error: null,
        processed_at: new Date().toISOString(),
      });
      return { result: 'processed_image_ai_sent' };
    }

    const history = await getConversationHistory(conversationId);
    let aiResponse;
    try {
      aiResponse = await generateAIResponse(
        messageText,
        merchantId,
        user.userId,
        conversationId,
        orderId,
        history
      );
    } catch (llmError) {
      logger.error(
        { llmError, conversationId, merchantId, inboundEventId: inbound.id },
        'LLM generation failed'
      );
      const steppedIn = await merchantSteppedIn();
      if (steppedIn) return steppedIn;
      const fallbackText = await firstContactText(buildAiFallbackMessage(messageText));
      const fallbackSend = await sendTrackedWhatsAppMessage({
        merchantId,
        inboundEventId: inbound.id,
        conversationId,
        userId: user.userId,
        to: phone,
        text: fallbackText,
        previewUrl: false,
        messageKind: 'ai_fallback',
        credentials,
      });

      if (fallbackSend.success) {
        await addMessageToConversation(conversationId, 'assistant', fallbackText);
        await handToTeam(conversationId);
        await setInboundStatus(inbound.id, 'processed', {
          last_error: null,
          processed_at: new Date().toISOString(),
        });
        return { result: 'processed_ai_fallback_sent' };
      }

      const retry = fallbackSend.retryable === true;
      await failInbound(inbound.id, fallbackSend.error || 'LLM failed and fallback message send failed', retry);
      return { result: 'failed_ai_and_fallback', retry };
    }

    await updateConversationState(conversationId, aiResponse.intent);
    // An opt-out the AI recognised in a sentence takes effect before the
    // confirmation is sent, so a failed send can't leave it unsaved.
    if (!keywordOptOut && aiResponse.intent === 'opt_out') {
      await recordCustomerOptOut(serviceClient, { merchantId, userId: user.userId, source: 'ai_intent' });
    }

    const steppedIn = await merchantSteppedIn();
    if (steppedIn) return steppedIn;

    const replyText = await firstContactText(aiResponse.response);
    const primarySend = await sendTrackedWhatsAppMessage({
      merchantId,
      inboundEventId: inbound.id,
      conversationId,
      userId: user.userId,
      to: phone,
      text: replyText,
      previewUrl: false,
      messageKind: 'ai_primary',
      credentials,
    });

    if (!primarySend.success) {
      const retry = primarySend.retryable === true;
      await failInbound(inbound.id, primarySend.error || 'Failed to send AI response', retry);
      return { result: 'failed_ai_send', retry };
    }

    await addMessageToConversation(conversationId, 'assistant', replyText);

    const optedOut = keywordOptOut || aiResponse.intent === 'opt_out';

    if (!optedOut && aiResponse.upsellTriggered && aiResponse.upsellMessage) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const upsellSend = await sendTrackedWhatsAppMessage({
        merchantId,
        inboundEventId: inbound.id,
        conversationId,
        userId: user.userId,
        to: phone,
        text: aiResponse.upsellMessage,
        previewUrl: true,
        messageKind: 'ai_upsell',
        credentials,
      });

      if (upsellSend.success) {
        await addMessageToConversation(conversationId, 'assistant', aiResponse.upsellMessage);
        await recordUpsellSent(serviceClient, {
          merchantId,
          userId: user.userId,
          orderId: orderId ?? null,
        });
      }
    }

    if (aiResponse.requiresHuman) {
      await handToTeam(conversationId);
    }

    await setInboundStatus(inbound.id, 'processed', {
      last_error: null,
      processed_at: new Date().toISOString(),
    });
    return { result: 'processed_ai_sent' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown processing error';
    logger.error({ error, inboundEventId: inbound.id }, 'Failed to process WhatsApp inbound event');
    await failInbound(inbound.id, message, true);
    // A database or network hiccup: worth another try (replays are idempotent).
    return { result: 'failed_unhandled', retry: true };
  }
}
