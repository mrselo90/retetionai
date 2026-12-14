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

export async function processWhatsAppInboundEvent(
  inboundEventId: string,
  expectedMerchantId?: string
): Promise<{ result: string }> {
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

  await setInboundStatus(inbound.id, 'processing', {
    attempts: (inbound.attempts || 0) + 1,
    processing_started_at: new Date().toISOString(),
    last_error: null,
    failed_at: null,
  });

  try {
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

    const credentials = await getEffectiveWhatsAppCredentials(merchantId);
    if (!credentials) {
      await setInboundStatus(inbound.id, 'failed', {
        last_error: 'WhatsApp credentials not configured',
      });
      return { result: 'failed_missing_credentials' };
    }

    if (isImageMessage) {
      const aiVisionEnabled = await canMerchantUseAiVision(merchantId);
      if (!aiVisionEnabled) {
        await setInboundStatus(inbound.id, 'ignored', {
          last_error: 'Image received on a plan or shop setting without AI vision access',
          processed_at: new Date().toISOString(),
        });
        return { result: 'ignored_image_plan_blocked' };
      }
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

      await setInboundStatus(inbound.id, 'failed', {
        last_error: sendResult.error || 'Failed to send default unknown-user reply',
      });
      return { result: 'failed_unknown_user_default_send' };
    }

    const { data: latestOrder } = await serviceClient
      .from('orders')
      .select('id')
      .eq('user_id', user.userId)
      .eq('merchant_id', merchantId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const orderId = latestOrder?.id as string | undefined;
    const conversationId = await getOrCreateConversation(user.userId, orderId, merchantId);
    // The assistant's first message to this customer says it is an AI
    // (@recete/shared aiDisclosure.ts), in the reply's language.
    const firstContactText = (text: string) =>
      withFirstContactAiDisclosure(serviceClient, { userId: user.userId, message: text, language: detectLanguage(text) });

    await addMessageToConversation(conversationId, 'user', userMessageForConversation);

    // A STOP takes effect here, before any branch: it used to be saved only
    // after the AI had replied, so in human mode, or when the AI or the send
    // failed, the customer stayed subscribed and the check-ins still went out.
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

    const { data: convData } = await serviceClient
      .from('conversations')
      .select('conversation_status')
      .eq('id', conversationId)
      .single();

    if (convData?.conversation_status === 'human') {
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
      await serviceClient
        .from('conversations')
        .update({
          escalation_status: 'pending',
          escalation_requested_at: new Date().toISOString(),
          conversation_status: 'human',
        })
        .eq('id', conversationId);
      await setInboundStatus(inbound.id, 'processed', {
        last_error: null,
        processed_at: new Date().toISOString(),
      });
      return { result: 'processed_chat_limit_handoff' };
    }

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
          await setInboundStatus(inbound.id, 'processed', {
            last_error: null,
            processed_at: new Date().toISOString(),
          });
          return { result: 'processed_image_fallback_sent' };
        }

        await setInboundStatus(inbound.id, 'failed', {
          last_error:
            fallbackSend.error || 'Vision analysis failed and fallback message send failed',
        });
        return { result: 'failed_image_ai_and_fallback' };
      }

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
        await setInboundStatus(inbound.id, 'failed', {
          last_error: primarySend.error || 'Failed to send AI vision response',
        });
        return { result: 'failed_image_ai_send' };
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
        await serviceClient
          .from('conversations')
          .update({
            escalation_status: 'pending',
            escalation_requested_at: new Date().toISOString(),
            conversation_status: 'human',
          })
          .eq('id', conversationId);
        await setInboundStatus(inbound.id, 'processed', {
          last_error: null,
          processed_at: new Date().toISOString(),
        });
        return { result: 'processed_ai_fallback_sent' };
      }

      await setInboundStatus(inbound.id, 'failed', {
        last_error: fallbackSend.error || 'LLM failed and fallback message send failed',
      });
      return { result: 'failed_ai_and_fallback' };
    }

    await updateConversationState(conversationId, aiResponse.intent);
    // An opt-out the AI recognised in a sentence takes effect before the
    // confirmation is sent, so a failed send can't leave it unsaved.
    if (!keywordOptOut && aiResponse.intent === 'opt_out') {
      await recordCustomerOptOut(serviceClient, { merchantId, userId: user.userId, source: 'ai_intent' });
    }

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
      await setInboundStatus(inbound.id, 'failed', {
        last_error: primarySend.error || 'Failed to send AI response',
      });
      return { result: 'failed_ai_send' };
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
        await recordUpsellSent(serviceClient, {
          merchantId,
          userId: user.userId,
          orderId: orderId ?? null,
        });
      }
    }

    if (aiResponse.requiresHuman) {
      await serviceClient
        .from('conversations')
        .update({
          escalation_status: 'pending',
          escalation_requested_at: new Date().toISOString(),
          conversation_status: 'human',
        })
        .eq('id', conversationId);
    }

    await setInboundStatus(inbound.id, 'processed', {
      last_error: null,
      processed_at: new Date().toISOString(),
    });
    return { result: 'processed_ai_sent' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown processing error';
    logger.error({ error, inboundEventId: inbound.id }, 'Failed to process WhatsApp inbound event');
    await setInboundStatus(inbound.id, 'failed', {
      last_error: message,
      failed_at: new Date().toISOString(),
    });
    return { result: 'failed_unhandled' };
  }
}
