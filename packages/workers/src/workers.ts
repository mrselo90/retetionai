/**
 * BullMQ Workers
 * Background job processors for queues
 */

import { DelayedError, Worker, WorkerOptions } from 'bullmq';
import {
  getRedisClient,
  getShopifyAccessToken,
  isFinalAttempt,
  getOrCreateConversationThread,
  getSupabaseServiceClient,
  pickMessageLanguage,
  orderMessageSkipReason,
  shopifyOrderReturnState,
  buildBuiltInWelcome,
  SCHEDULED_MESSAGE_TEMPLATES,
  type MessageLanguage,
  logger,
  withFirstContactAiDisclosure,
  decideAutomatedSend,
  sendWindowForMerchant,
  sendWindowStartAtOrAfter,
  recordFunnelEvent,
} from '@recete/shared';
import { trackWorkerJob } from './lib/nrEvents.js';
import {
  buildShopifyProductFallbackContent,
  QUEUE_NAMES,
  ScheduledMessageJobData,
  ScrapeJobData,
  AnalyticsJobData,
  GdprJobData,
  WhatsAppInboundJobData,
  getUsageInstructionsForProductIds,
  fetchShopifyProductByHandle,
  type ProductInstructionRow,
} from '@recete/shared';
import { sendWhatsAppMessage, getEffectiveWhatsAppCredentials } from './lib/whatsapp.js';
import { scrapeProductPage } from './lib/scraper.js';

type CommerceEventJobData = {
  externalEventId: string;
  merchantId: string;
};

const COMMERCE_EVENTS_QUEUE = 'commerce-events';

type WorkerLang = MessageLanguage;
const WORKER_TEMPLATES = SCHEDULED_MESSAGE_TEMPLATES;

/** pickMessageLanguage (@recete/shared) for a merchant. */
/** Test orders' external ids: "test-..." from the Shopify app, "TEST-..." from the admin test kit. */
export function isTestOrderId(externalOrderId: string | null | undefined): boolean {
  return /^test-/i.test(String(externalOrderId || ''));
}

async function recordFirstCustomerMessage(
  serviceClient: ReturnType<typeof getSupabaseServiceClient>,
  merchantId: string,
  orderId: string | null | undefined,
  type: string
): Promise<void> {
  try {
    if (orderId) {
      const { data } = await serviceClient
        .from('orders')
        .select('external_order_id')
        .eq('id', orderId)
        .eq('merchant_id', merchantId)
        .maybeSingle();
      if (isTestOrderId((data as { external_order_id?: string } | null)?.external_order_id)) return;
    }
    await recordFunnelEvent(merchantId, 'first_customer_message_sent', {
      metadata: { source: 'scheduled_message', kind: type },
    });
  } catch {
    // Funnel rows are best effort.
  }
}

async function getMessageLanguage(
  serviceClient: ReturnType<typeof getSupabaseServiceClient>,
  merchantId: string,
  personaSettings: Record<string, unknown>
): Promise<WorkerLang> {
  if (typeof personaSettings?.default_language === 'string') {
    return pickMessageLanguage(personaSettings.default_language, null);
  }
  const { data } = await serviceClient
    .from('shop_settings')
    .select('enabled_langs')
    .eq('shop_id', merchantId)
    .maybeSingle();
  return pickMessageLanguage(null, (data as { enabled_langs?: unknown } | null)?.enabled_langs);
}

function uniqueNonEmpty(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean))];
}

function buildProductListText(productNames: string[]): string {
  if (productNames.length === 0) return '-';
  return productNames.map((name) => `- ${name}`).join('\n');
}

function buildInlineProductNames(productNames: string[]): string {
  if (productNames.length === 0) return 'your products';
  if (productNames.length === 1) return productNames[0];
  if (productNames.length === 2) return `${productNames[0]} and ${productNames[1]}`;
  return `${productNames.slice(0, -1).join(', ')}, and ${productNames[productNames.length - 1]}`;
}

export function getInternalApiBaseUrl(): string {
  const configured =
    process.env.INTERNAL_API_URL?.trim() ||
    process.env.API_INTERNAL_URL?.trim() ||
    process.env.VITE_API_URL?.trim() ||
    process.env.API_URL?.trim() ||
    '';

  if (!configured) {
    return 'http://127.0.0.1:3002';
  }

  // Production safety: older env files may still point workers to legacy local web port (3001),
  // which returns HTML/404 for internal API routes. Normalize to API local port.
  if (process.env.NODE_ENV === 'production') {
    try {
      const parsed = new URL(configured);
      if (
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
        parsed.port === '3001'
      ) {
        return 'http://127.0.0.1:3002';
      }
    } catch {
      // Keep original value if URL parsing fails.
    }
  }

  return configured;
}

function applyWelcomeTemplate(
  template: string,
  context: {
    customerFirstName?: string | null;
    orderNumber?: string | null;
    productList?: string | null;
    productNames?: string | null;
    productCount?: number | null;
    botName?: string | null;
  }
): string {
  const customerFirstName = context.customerFirstName?.trim() || 'Customer';
  const orderNumber = context.orderNumber?.trim() || '-';
  const productList = context.productList?.trim() || '-';
  const productNames = context.productNames?.trim() || 'your products';
  const productCount =
    typeof context.productCount === 'number' ? String(context.productCount) : '0';
  const botName = context.botName?.trim() || 'Recete';

  return template
    .replace(/\{\{\s*customer_first_name\s*\}\}/gi, customerFirstName)
    .replace(/\{\{\s*order_number\s*\}\}/gi, orderNumber)
    .replace(/\{\{\s*product_list\s*\}\}/gi, productList)
    .replace(/\{\{\s*product_names\s*\}\}/gi, productNames)
    .replace(/\{\{\s*product_count\s*\}\}/gi, productCount)
    .replace(/\{\{\s*bot_name\s*\}\}/gi, botName);
}

type ConversationHistoryMessage = {
  role: 'user' | 'assistant' | 'merchant';
  content: string;
  timestamp: string;
};

async function appendAssistantMessageToConversation(
  serviceClient: ReturnType<typeof getSupabaseServiceClient>,
  conversationId: string,
  content: string
): Promise<void> {
  const timestampIso = new Date().toISOString();
  const { error: appendError } = await serviceClient.rpc('append_conversation_message_atomic', {
    conversation_uuid: conversationId,
    message_role: 'assistant',
    message_content: content,
    message_timestamp: timestampIso,
  });

  if (!appendError) return;
  if ((appendError as any)?.code !== '42883') {
    throw new Error(`Failed to append conversation history: ${appendError.message}`);
  }

  // Fallback if migration is not applied yet.
  const { data: conversation, error: fetchError } = await serviceClient
    .from('conversations')
    .select('history')
    .eq('id', conversationId)
    .single();

  if (fetchError || !conversation) {
    throw new Error(`Conversation not found: ${fetchError?.message || 'unknown error'}`);
  }

  const history = Array.isArray(conversation.history)
    ? ([...conversation.history] as ConversationHistoryMessage[])
    : [];

  history.push({
    role: 'assistant',
    content,
    timestamp: timestampIso,
  });

  const { error: updateError } = await serviceClient
    .from('conversations')
    .update({
      history,
      updated_at: timestampIso,
    })
    .eq('id', conversationId);

  if (updateError) {
    throw new Error(`Failed to update conversation history: ${updateError.message}`);
  }
}

import {
  scheduledMessagesQueue,
  scrapeJobsQueue,
  analyticsQueue,
  whatsappInboundQueue,
} from './queues.js';

const connection = getRedisClient();

function buildSendFailureError(sendResult: {
  error?: string;
  provider?: string;
  httpStatus?: number;
  errorCode?: string;
  failureCategory?: string;
  retryAfterMs?: number;
}): Error {
  const details = [
    sendResult.provider ? `provider=${sendResult.provider}` : null,
    sendResult.httpStatus ? `status=${sendResult.httpStatus}` : null,
    sendResult.errorCode ? `code=${sendResult.errorCode}` : null,
    sendResult.failureCategory ? `category=${sendResult.failureCategory}` : null,
    sendResult.retryAfterMs ? `retryAfterMs=${sendResult.retryAfterMs}` : null,
  ]
    .filter(Boolean)
    .join(' ');

  return new Error(
    [sendResult.error || 'Failed to send message', details].filter(Boolean).join(' | ')
  );
}

type ServiceClient = ReturnType<typeof getSupabaseServiceClient>;

/**
 * Record why a scheduled message did not go out (migration 055). Without this
 * a skipped task stayed 'pending' forever, which also blocked rescheduling.
 * Only a still-pending row changes: a cancelled one keeps its status.
 */
async function markTaskSkipped(
  serviceClient: ServiceClient,
  task: { userId: string; orderId?: string; type: string },
  reason: string
): Promise<void> {
  const query = serviceClient
    .from('scheduled_tasks')
    .update({ status: 'skipped', status_reason: reason })
    .eq('user_id', task.userId)
    .eq('task_type', task.type)
    .eq('status', 'pending');
  if (task.orderId) query.eq('order_id', task.orderId);
  const { error } = await query;
  if (error) {
    logger.warn({ error, ...task, reason }, '[Scheduled Message] Could not mark task skipped');
  }
}

/** While the store's line is down, look again this often (no attempt spent). */
const NOT_CONNECTED_RETRY_MS = 15 * 60_000;

/** Spread deferred sends over the first minutes of the window, not one burst. */
function jitterMs(maxMinutes: number): number {
  return Math.floor(Math.random() * maxMinutes * 60_000);
}

const defaultWorkerOptions: WorkerOptions = {
  connection,
  concurrency: 5, // Process 5 jobs concurrently
  limiter: {
    max: 10, // Max 10 jobs
    duration: 1000, // Per second
  },
};

/**
 * Scheduled Messages Worker
 * Processes scheduled WhatsApp messages
 */
export const scheduledMessagesWorker = new Worker<ScheduledMessageJobData>(
  QUEUE_NAMES.SCHEDULED_MESSAGES,
  async (job, token) => {
    const {
      type,
      userId,
      orderId,
      merchantId,
      messageTemplate,
      to,
      scheduledFor,
      productIds,
      productNames: jobProductNames,
    } = job.data;

    logger.info({ type, userId, orderId }, '[Scheduled Message] Processing job');

    try {
      const serviceClient = getSupabaseServiceClient();

      const { data: merchant, error: merchantError } = await serviceClient
        .from('merchants')
        .select('subscription_status')
        .eq('id', merchantId)
        .maybeSingle();

      const { data: integration, error: integrationError } = await serviceClient
        .from('integrations')
        .select('status')
        .eq('merchant_id', merchantId)
        .eq('provider', 'shopify')
        .maybeSingle();

      // A failed read is not "inactive": skipping settles the task for good,
      // and the customer never gets the message. Throwing retries it.
      if (merchantError || integrationError) {
        throw new Error(
          `Could not check the store before sending: ${(merchantError || integrationError)!.message}`
        );
      }

      if (!integration || integration.status !== 'active') {
        logger.warn(
          { merchantId, jobId: job.id },
          '[Scheduled Message] Skipping inactive Shopify integration'
        );
        await markTaskSkipped(serviceClient, { userId, orderId, type }, 'inactive_integration');
        return { skipped: true, reason: 'inactive_integration' };
      }

      // An approved plan only: 'trial' is what install sets before any plan is
      // picked, and it never ended, so stores that never paid got messages.
      if (merchant?.subscription_status !== 'active') {
        logger.warn(
          { merchantId, jobId: job.id, status: merchant?.subscription_status ?? null },
          '[Scheduled Message] Skipping inactive subscription'
        );
        await markTaskSkipped(serviceClient, { userId, orderId, type }, 'inactive_subscription');
        return { skipped: true, reason: 'inactive_subscription' };
      }

      // Every scheduled message needs the customer's opt-in when it is sent,
      // not only when it was scheduled days earlier: they may have replied STOP
      // in between. Nothing checked this, so an opt-out never stopped the
      // day-3/day-14 check-ins or upsells already queued for that customer.
      const { data: recipient, error: recipientError } = await serviceClient
        .from('users')
        .select('consent_status')
        .eq('id', userId)
        .eq('merchant_id', merchantId)
        .maybeSingle();

      if (recipientError) {
        throw new Error(`Could not verify consent before sending: ${recipientError.message}`);
      }

      const mayMessage = job.data.isTest
        ? recipient && recipient.consent_status !== 'opt_out'
        : recipient?.consent_status === 'opt_in';
      if (!mayMessage) {
        logger.info(
          {
            merchantId,
            userId,
            jobId: job.id,
            type,
            consent: recipient?.consent_status ?? 'missing',
          },
          '[Scheduled Message] Skipping: customer has not opted in'
        );
        await markTaskSkipped(serviceClient, { userId, orderId, type }, 'no_consent');
        return { skipped: true, reason: 'no_consent' };
      }

      // A cancelled or returned order, or a cancelled task, gets no more messages.
      let orderName: string | null = null;
      if (orderId) {
        const [{ data: order, error: orderError }, { data: task, error: taskError }] = await Promise.all([
          serviceClient
            .from('orders')
            .select('status, external_order_id')
            .eq('id', orderId)
            .eq('merchant_id', merchantId)
            .maybeSingle(),
          serviceClient
            .from('scheduled_tasks')
            .select('status')
            .eq('user_id', userId)
            .eq('order_id', orderId)
            .eq('task_type', type)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle(),
        ]);
        if (orderError || taskError) {
          throw new Error(`Could not check the order before sending: ${(orderError || taskError)!.message}`);
        }
        orderName = (order as { external_order_id?: string } | null)?.external_order_id ?? null;
        // Already sent (or settled) by an earlier job for this task: a
        // re-added job must never send it again.
        const taskStatus = (task as { status?: string } | null)?.status;
        if (taskStatus === 'completed' || taskStatus === 'skipped') {
          logger.info({ merchantId, orderId, jobId: job.id, type, taskStatus }, '[Scheduled Message] Already settled; skipping');
          return { skipped: true, reason: `task_${taskStatus}` };
        }
        const skipReason = orderMessageSkipReason(
          (order as { status?: string } | null)?.status,
          (task as { status?: string } | null)?.status
        );
        if (skipReason) {
          logger.info({ merchantId, orderId, jobId: job.id, type, skipReason }, '[Scheduled Message] Skipping');
          await markTaskSkipped(serviceClient, { userId, orderId, type }, skipReason);
          return { skipped: true, reason: skipReason };
        }
      }

      // Quiet hours and staleness (@recete/shared sendWindow.ts). These are
      // automated, business-initiated messages: never at night, and not days
      // late in a burst after an outage or a backdated delivery.
      const sendWindow = await sendWindowForMerchant(merchantId);
      const sendDecision = decideAutomatedSend({
        window: sendWindow,
        scheduledFor: new Date(scheduledFor),
        queuedAt: new Date(job.data.originallyQueuedAt ?? job.timestamp),
      });
      if (sendDecision.action === 'skip') {
        logger.info(
          { merchantId, orderId, jobId: job.id, type, scheduledFor, reason: sendDecision.reason },
          '[Scheduled Message] Skipping: too late to send'
        );
        await markTaskSkipped(serviceClient, { userId, orderId, type }, sendDecision.reason);
        return { skipped: true, reason: sendDecision.reason };
      }
      if (sendDecision.action === 'defer' && token && !job.data.isTest) {
        await job.moveToDelayed(sendDecision.until.getTime() + jitterMs(30), token);
        logger.info(
          { jobId: job.id, merchantId, type, until: sendDecision.until.toISOString() },
          '[Scheduled Message] Outside the send window; deferred'
        );
        throw new DelayedError();
      }

      // The store's linked line (null while it is not connected).
      const credentials = await getEffectiveWhatsAppCredentials(merchantId);

      if (!credentials) {
        // Usually a reconnect, a restart or a temporary ban: look again in a
        // while without spending one of the job's attempts. The stale cutoff
        // above ends this if the line stays down.
        if (token) {
          await job.moveToDelayed(Date.now() + NOT_CONNECTED_RETRY_MS + jitterMs(2), token);
          logger.info({ jobId: job.id, merchantId, type }, '[Scheduled Message] WhatsApp line not connected; deferred');
          throw new DelayedError();
        }
        throw new Error('WhatsApp credentials not configured');
      }

      // Refunded or sent back in Shopify: asked last, so it is as fresh as can be.
      if (orderId && orderName && !job.data.isTest && !isTestOrderId(orderName)) {
        const returnState = await shopifyOrderReturnState(merchantId, orderName);
        if (returnState) {
          logger.info({ merchantId, orderId, jobId: job.id, type, returnState }, '[Scheduled Message] Skipping');
          await markTaskSkipped(serviceClient, { userId, orderId, type }, returnState);
          // An open return says nothing final about the order yet.
          if (returnState !== 'return_open') {
            const { error: statusError } = await serviceClient
              .from('orders')
              .update({ status: returnState === 'order_cancelled' ? 'cancelled' : 'returned' })
              .eq('id', orderId)
              .eq('merchant_id', merchantId);
            if (statusError) {
              logger.warn({ statusError, orderId }, '[Scheduled Message] Could not store the order as returned');
            }
          }
          return { skipped: true, reason: returnState };
        }
      }

      // Generate message if template not provided
      let message = messageTemplate;
      let botNameForWelcome: string | null = null;
      let welcomeProductNames: string[] = [];
      let welcomeOrderNumber: string | null = null;
      let welcomeCustomerFirstName: string | null = null;
      // The language the message is written in, for the AI note below.
      let messageLanguage: string | null = null;

      if (!message) {
        // Determine merchant language from persona_settings.default_language (fallback: 'tr')
        const { data: merchantRow } = await serviceClient
          .from('merchants')
          .select('persona_settings')
          .eq('id', merchantId)
          .single();
        const personaSettings = (merchantRow?.persona_settings as any) || {};
        const lang = await getMessageLanguage(serviceClient, merchantId, personaSettings);
        messageLanguage = lang;
        const tpl = WORKER_TEMPLATES[lang] || WORKER_TEMPLATES.tr;
        const customWelcomeTemplate =
          typeof personaSettings?.whatsapp_welcome_template === 'string' &&
          personaSettings.whatsapp_welcome_template.trim().length > 0
            ? personaSettings.whatsapp_welcome_template.trim()
            : null;
        botNameForWelcome =
          typeof personaSettings?.bot_name === 'string' ? personaSettings.bot_name : null;

        // T+0 welcome: build beauty-consultant message from product usage instructions
        if (type === 'welcome' && productIds && productIds.length > 0) {
          const instructions = await getUsageInstructionsForProductIds(merchantId, productIds);

          // message_send_mode: 'always' (default) or 'all_products_required'
          // When set to 'all_products_required', skip the message if any ordered product
          // is missing from Recete's knowledge base.
          const messageSendMode = (personaSettings as any)?.message_send_mode || 'always';
          if (
            messageSendMode === 'all_products_required' &&
            instructions.length < productIds.length
          ) {
            logger.info(
              { merchantId, jobId: job.id, productIds, instructionCount: instructions.length },
              '[Scheduled Message] Skipping: not all products have knowledge defined (message_send_mode=all_products_required)'
            );
            await markTaskSkipped(serviceClient, { userId, orderId, type }, 'product_knowledge_required');
            return { skipped: true, reason: 'product_knowledge_required' };
          }

          const instructionProductNames = uniqueNonEmpty(
            instructions.map((row: ProductInstructionRow) => row.product_name)
          );
          let productNames =
            instructionProductNames.length > 0
              ? instructionProductNames
              : uniqueNonEmpty(jobProductNames || []);

          if (productNames.length === 0) {
            const { data: products } = await serviceClient
              .from('products')
              .select('name, external_id')
              .eq('merchant_id', merchantId)
              .in('external_id', productIds);
            productNames = uniqueNonEmpty((products || []).map((p: any) => p.name));
          }

          if (orderId) {
            const { data: orderRow } = await serviceClient
              .from('orders')
              .select('external_order_id')
              .eq('id', orderId)
              .eq('merchant_id', merchantId)
              .single();
            welcomeOrderNumber =
              (orderRow as { external_order_id?: string } | null)?.external_order_id || null;
          }
          const { data: userRow } = await serviceClient
            .from('users')
            .select('name')
            .eq('id', userId)
            .eq('merchant_id', merchantId)
            .maybeSingle();
          welcomeCustomerFirstName =
            ((userRow as { name?: string | null } | null)?.name || '').trim().split(/\s+/)[0] ||
            null;
          welcomeProductNames = productNames;

          const welcomeContext = {
            customerFirstName: welcomeCustomerFirstName,
            orderNumber: welcomeOrderNumber,
            productList: buildProductListText(productNames),
            productNames: buildInlineProductNames(productNames),
            productCount: productNames.length,
            botName: botNameForWelcome,
          };

          if (customWelcomeTemplate) {
            message = applyWelcomeTemplate(customWelcomeTemplate, welcomeContext);
          } else {
            message = buildBuiltInWelcome(lang, instructions);
          }
        } else if (type === 'welcome' && customWelcomeTemplate) {
          if (orderId) {
            const { data: orderRow } = await serviceClient
              .from('orders')
              .select('external_order_id')
              .eq('id', orderId)
              .eq('merchant_id', merchantId)
              .single();
            welcomeOrderNumber =
              (orderRow as { external_order_id?: string } | null)?.external_order_id || null;
          }
          const { data: userRow } = await serviceClient
            .from('users')
            .select('name')
            .eq('id', userId)
            .eq('merchant_id', merchantId)
            .maybeSingle();
          welcomeCustomerFirstName =
            ((userRow as { name?: string | null } | null)?.name || '').trim().split(/\s+/)[0] ||
            null;
          message = applyWelcomeTemplate(customWelcomeTemplate, {
            customerFirstName: welcomeCustomerFirstName,
            orderNumber: welcomeOrderNumber,
            productList: '-',
            productNames: 'your products',
            productCount: 0,
            botName: botNameForWelcome,
          });
        } else {
          message = tpl[type] || tpl.welcome;
        }
      }

      // The assistant's first message to a customer says it is an AI
      // (@recete/shared aiDisclosure.ts). A message given in the job carries no
      // language; the merchant's default is the best guess.
      if (!messageLanguage) {
        const { data: merchantRow } = await serviceClient
          .from('merchants')
          .select('persona_settings')
          .eq('id', merchantId)
          .maybeSingle();
        messageLanguage = await getMessageLanguage(
          serviceClient,
          merchantId,
          (merchantRow?.persona_settings as any) || {}
        );
      }
      message = await withFirstContactAiDisclosure(serviceClient, {
        userId,
        message,
        language: messageLanguage,
      });

      // The Twilio-only branch that sent the welcome as an approved Content
      // template outside the 24-hour window went with Twilio (2026-09-24).
      const sendResult = await sendWhatsAppMessage(
        {
          to,
          text: message,
          preview_url: false,
          // The same for every retry of this job, new for a job added later.
          dedupeKey: `${job.id}:${job.timestamp}`,
        },
        credentials
      );

      if (!sendResult.success) {
        // The linked number's daily allowance is used up (wa-worker caps.go).
        // Retrying in seconds would burn the job's attempts and fail it; wait
        // for the allowance to reset instead, without spending an attempt.
        if (sendResult.rateLimited && sendResult.retryAfterMs && token) {
          // retryAfterMs is when the allowance resets; that can be night in the store.
          const resumeAt = sendWindowStartAtOrAfter(
            new Date(Date.now() + sendResult.retryAfterMs),
            sendWindow
          );
          await job.moveToDelayed(resumeAt.getTime() + jitterMs(30), token);
          logger.info(
            { jobId: job.id, merchantId, retryAfterMs: sendResult.retryAfterMs, resumeAt: resumeAt.toISOString() },
            '[Scheduled Message] Daily WhatsApp cap reached; deferred'
          );
          throw new DelayedError();
        }
        // The line dropped between the credentials check and the send (409).
        if (sendResult.notConnected && token) {
          await job.moveToDelayed(Date.now() + NOT_CONNECTED_RETRY_MS + jitterMs(2), token);
          logger.info({ jobId: job.id, merchantId, type }, '[Scheduled Message] WhatsApp line not connected; deferred');
          throw new DelayedError();
        }
        if (sendResult.retryable) {
          throw buildSendFailureError(sendResult);
        }

        logger.warn(
          {
            jobId: job.id,
            merchantId,
            userId,
            orderId,
            provider: sendResult.provider,
            httpStatus: sendResult.httpStatus,
            errorCode: sendResult.errorCode,
            category: sendResult.failureCategory,
          },
          '[Scheduled Message] Permanent provider failure; not retrying'
        );

        const failQuery = serviceClient
          .from('scheduled_tasks')
          .update({ status: 'failed' })
          .eq('user_id', userId)
          .eq('task_type', type)
          .eq('status', 'pending');
        if (orderId) failQuery.eq('order_id', orderId);
        await failQuery;

        return {
          success: false,
          permanentFailure: true,
          reason: sendResult.error || 'Failed to send message',
        };
      }

      // Best-effort: mirror outbound automated messages into conversations so they appear in the dashboard
      try {
        if (message && message.trim()) {
          const conversationId = await getOrCreateConversationThread(serviceClient, {
            userId,
            orderId,
            merchantId,
          });
          await appendAssistantMessageToConversation(serviceClient, conversationId, message);
        }
      } catch (conversationLogError) {
        logger.warn(
          { err: conversationLogError, userId, orderId, type },
          '[Scheduled Message] Failed to record outbound message in conversation history'
        );
      }

      // Best-effort: increment usage tracking (if DB function exists)
      try {
        await serviceClient.rpc('increment_usage', {
          merchant_uuid: merchantId,
          period_start: new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString(),
          messages_count: 1,
          api_calls_count: 0,
          storage_bytes_count: 0,
        });
      } catch {
        // ignore - usage tracking is non-critical for message delivery
      }

      // Update scheduled task status — scoped to order_id to avoid affecting other orders
      const completeQuery = serviceClient
        .from('scheduled_tasks')
        .update({ status: 'completed' })
        .eq('user_id', userId)
        .eq('task_type', type)
        .eq('status', 'pending')
        .lte('execute_at', new Date().toISOString());
      if (orderId) completeQuery.eq('order_id', orderId);
      const { error: updateError } = await completeQuery;

      if (updateError) {
        console.error('Failed to update scheduled task:', updateError);
      }

      // Log analytics event
      // FUTURE: Add analytics event for product scraping completion

      logger.info({ type, userId, orderId }, '[Scheduled Message] Message sent successfully');

      // Funnel: the store's first real customer message. Test orders (the
      // setup's "Send test WhatsApp", the admin test kit) are not customers.
      void recordFirstCustomerMessage(serviceClient, merchantId, orderId, type);

      return {
        success: true,
        type,
        userId,
        messageId: sendResult.messageId,
      };
    } catch (error) {
      // Deferred, not failed: the task stays pending until it runs again.
      if (error instanceof DelayedError) throw error;

      logger.error(
        error instanceof Error ? error : new Error(String(error)),
        `[Scheduled Message] Job ${job.id} failed`
      );

      // BullMQ retries the job; the task must stay pending until the last try,
      // or a later successful retry can't mark it completed.
      if (!isFinalAttempt(job)) {
        logger.warn(
          { jobId: job.id, attemptsMade: job.attemptsMade, maxAttempts: job.opts.attempts },
          '[Scheduled Message] Will retry; task stays pending'
        );
        throw error;
      }

      // Update task status to failed, scoped to this order like the other updates
      try {
        const serviceClient = getSupabaseServiceClient();
        const finalFailQuery = serviceClient
          .from('scheduled_tasks')
          .update({ status: 'failed' })
          .eq('user_id', userId)
          .eq('task_type', type)
          .eq('status', 'pending');
        if (orderId) finalFailQuery.eq('order_id', orderId);
        await finalFailQuery;
      } catch (updateError) {
        logger.error(updateError, 'Failed to update task status');
      }

      throw error;
    }
  },
  {
    ...defaultWorkerOptions,
    concurrency: 3, // Lower concurrency for message sending
  }
);

/**
 * Commerce events worker
 * Processes stored external_events asynchronously after Shopify webhook ingestion.
 */
export const commerceEventsWorker = new Worker<CommerceEventJobData>(
  COMMERCE_EVENTS_QUEUE,
  async (job) => {
    const { externalEventId, merchantId } = job.data;
    const internalSecret = process.env.INTERNAL_SERVICE_SECRET?.trim();
    const apiUrl = getInternalApiBaseUrl();

    if (!internalSecret) {
      throw new Error('INTERNAL_SERVICE_SECRET is required for commerce event worker');
    }

    const response = await fetch(`${apiUrl}/api/events/${externalEventId}/process`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Secret': internalSecret,
        'X-Internal-Merchant-Id': merchantId,
      },
      body: '{}',
      signal: AbortSignal.timeout(30_000),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(
        `Commerce process API failed (${response.status}): ${errText || 'unknown error'}`
      );
    }

    return {
      success: true,
      externalEventId,
      merchantId,
    };
  },
  {
    ...defaultWorkerOptions,
    concurrency: 8,
  }
);

/**
 * GDPR jobs worker
 * Processes durable Shopify privacy jobs after the webhook returns 200 OK.
 */
export const gdprJobsWorker = new Worker<GdprJobData>(
  QUEUE_NAMES.GDPR_JOBS,
  async (job) => {
    const { gdprJobId, merchantId } = job.data;
    const internalSecret = process.env.INTERNAL_SERVICE_SECRET?.trim();
    const apiUrl = getInternalApiBaseUrl();

    if (!internalSecret) {
      throw new Error('INTERNAL_SERVICE_SECRET is required for GDPR jobs worker');
    }

    const response = await fetch(`${apiUrl}/api/gdpr/jobs/${gdprJobId}/process`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Secret': internalSecret,
        'X-Internal-Merchant-Id': merchantId,
      },
      body: '{}',
      signal: AbortSignal.timeout(30_000),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(
        `GDPR job process API failed (${response.status}): ${errText || 'unknown error'}`
      );
    }

    return {
      success: true,
      gdprJobId,
      merchantId,
    };
  },
  {
    ...defaultWorkerOptions,
    concurrency: 2,
  }
);

/**
 * Scrape Jobs Worker
 * Processes product URL scraping and embedding generation
 */
export const scrapeJobsWorker = new Worker<ScrapeJobData>(
  QUEUE_NAMES.SCRAPE_JOBS,
  async (job) => {
    const { productId, merchantId, url } = job.data;

    logger.info({ productId, url, merchantId }, '[Scrape Job] Processing product');

    try {
      const internalSecret = process.env.INTERNAL_SERVICE_SECRET;
      const internalHeaders = {
        'Content-Type': 'application/json',
        ...(internalSecret ? { 'X-Internal-Secret': internalSecret } : {}),
        'X-Internal-Merchant-Id': merchantId,
      };

      // Step 1: Scrape product
      const scrapeResult = await scrapeProductPage(url);

      if (!scrapeResult.success) {
        throw new Error(scrapeResult.error || 'Scraping failed');
      }

      let rawContent = scrapeResult.product!.rawContent;
      let title = scrapeResult.product?.title || 'Unknown Product';

      // Detect Shopify password protection
      if (rawContent && rawContent.toLowerCase().includes('password protected')) {
        const isShopifyUrl = url.includes('.myshopify.com') || url.includes('/products/');
        if (isShopifyUrl) {
          const serviceClient = getSupabaseServiceClient();
          const { data: integration } = await serviceClient
            .from('integrations')
            .select('id, auth_data')
            .eq('merchant_id', merchantId)
            .eq('provider', 'shopify')
            .eq('status', 'active')
            .maybeSingle();

          if (integration) {
            const parsedUrl = new URL(url);
            const handleMatch = parsedUrl.pathname.match(/\/products\/([^/?]+)/);
            const handle = handleMatch ? handleMatch[1] : null;

            if (handle) {
              try {
                logger.info(
                  { merchantId, productId, handle },
                  '[Scrape Job] Storefront blocked; trying Admin API fallback'
                );
                const { shop, accessToken } = await getShopifyAccessToken(integration);
                const shopifyProduct = await fetchShopifyProductByHandle(
                  shop,
                  accessToken,
                  handle
                );

                const fallbackContent = shopifyProduct
                  ? buildShopifyProductFallbackContent(shopifyProduct)
                  : '';

                if (shopifyProduct && fallbackContent) {
                  rawContent = fallbackContent;
                  title = shopifyProduct.title || title;
                  logger.info(
                    { merchantId, productId },
                    '[Scrape Job] Admin API fallback successful'
                  );
                }
              } catch (err) {
                logger.error(
                  { err, merchantId, productId },
                  '[Scrape Job] Admin API fallback failed'
                );
              }
            }
          }
        }
      }

      // If still password protected, throw error
      if (rawContent.toLowerCase().includes('password protected')) {
        throw new Error('Store is password protected. Cannot scrape storefront.');
      }

      // Step 2: Enrich product content with LLM via API (internal route)
      const apiUrl = getInternalApiBaseUrl();
      let enrichedText = rawContent;
      try {
        const enrichRes = await fetch(`${apiUrl}/api/products/enrich`, {
          method: 'POST',
          headers: internalHeaders,
          body: JSON.stringify({
            rawText: rawContent,
            title,
            rawSections: scrapeResult.product?.rawSections,
            productId,
            sourceUrl: url,
            sourceType: 'scrape_enrich_worker',
          }),
          signal: AbortSignal.timeout(120_000),
        });
        if (enrichRes.ok) {
          const { enrichedText: et } = (await enrichRes.json()) as { enrichedText?: string };
          if (et) enrichedText = et;
        }
      } catch (err) {
        logger.error({ err }, 'Failed to call enrich API');
      }

      // Step 3: Update product with scraped and enriched content
      const serviceClient = getSupabaseServiceClient();
      const { error: updateError } = await serviceClient
        .from('products')
        .update({
          raw_text: rawContent,
          enriched_text: enrichedText,
          last_scraped_at: new Date().toISOString(),
        })
        .eq('id', productId)
        .eq('merchant_id', merchantId);

      if (updateError) {
        throw new Error(`Failed to update product: ${updateError.message}`);
      }

      // Step 4: Generate embeddings through the API, which owns chunking and
      // indexing (it reads the enriched text saved just above).

      const embedRes = await fetch(`${apiUrl}/api/products/${productId}/generate-embeddings`, {
        method: 'POST',
        headers: internalHeaders,
        signal: AbortSignal.timeout(120_000),
      });

      if (!embedRes.ok) {
        const errJson = (await embedRes.json().catch(() => ({}))) as any;
        throw new Error(errJson.error || 'Embedding generation failed');
      }

      const embeddingResult = (await embedRes.json()) as {
        chunksCreated: number;
        totalTokens: number;
      };

      logger.info(
        {
          productId,
          chunksCreated: embeddingResult.chunksCreated,
          totalTokens: embeddingResult.totalTokens,
        },
        'Product processed successfully'
      );

      return {
        success: true,
        productId,
        chunksCreated: embeddingResult.chunksCreated,
        totalTokens: embeddingResult.totalTokens,
      };
    } catch (error) {
      logger.error(
        error instanceof Error ? error : new Error(String(error)),
        `Scrape job ${job.id} failed`
      );
      throw error;
    }
  },
  {
    ...defaultWorkerOptions,
    concurrency: 2, // Lower concurrency for scraping (resource intensive)
  }
);

/**
 * Analytics Worker
 * Processes analytics events asynchronously
 */
export const analyticsWorker = new Worker<AnalyticsJobData>(
  QUEUE_NAMES.ANALYTICS,
  async (job) => {
    const { merchantId, eventType, value, sentimentScore } = job.data;

    logger.info(
      { eventType, merchantId, value, sentimentScore },
      '[Analytics] Processing analytics event'
    );

    // FUTURE: Implement analytics processing worker for aggregating metrics
    // 1. Insert into analytics_events table
    // 2. Update daily_stats materialized view (if needed)
    // 3. Trigger alerts if needed

    return { success: true, eventType };
  },
  {
    ...defaultWorkerOptions,
    concurrency: 10, // Higher concurrency for analytics (lightweight)
  }
);

const INBOUND_PROCESS_TIMEOUT_MS = 180_000;

/**
 * WhatsApp inbound worker
 * Dequeues inbound events and asks API to process them with full AI/RAG stack.
 */
export const whatsappInboundWorker = new Worker<WhatsAppInboundJobData>(
  QUEUE_NAMES.WHATSAPP_INBOUND,
  async (job) => {
    const { inboundEventId, merchantId } = job.data;
    const internalSecret = process.env.INTERNAL_SERVICE_SECRET?.trim();
    const apiUrl = getInternalApiBaseUrl();

    if (!internalSecret) {
      throw new Error('INTERNAL_SERVICE_SECRET is required for whatsapp inbound worker');
    }

    const response = await fetch(
      `${apiUrl}/api/whatsapp/inbound-events/${inboundEventId}/process`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Secret': internalSecret,
          'X-Internal-Merchant-Id': merchantId,
        },
        body: '{}',
        // Longer than the API's worst case: an LLM answer plus a humanized
        // send (up to 120s in @recete/shared whatsappWorker.ts). Timing out
        // first used to fail the job while the reply was still going out.
        signal: AbortSignal.timeout(INBOUND_PROCESS_TIMEOUT_MS),
      }
    );

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(
        `Inbound process API failed (${response.status}): ${errText || 'unknown error'}`
      );
    }

    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    logger.info(
      { inboundEventId, merchantId, result: data?.result || null },
      '[WhatsApp Inbound] Processed inbound event'
    );

    return {
      success: true,
      inboundEventId,
      merchantId,
      result: data?.result || null,
    };
  },
  {
    ...defaultWorkerOptions,
    concurrency: 8,
  }
);

/**
 * Get all workers (for graceful shutdown, health check, etc.)
 */
export function getAllWorkers() {
  return [
    scheduledMessagesWorker,
    scrapeJobsWorker,
    analyticsWorker,
    commerceEventsWorker,
    gdprJobsWorker,
    whatsappInboundWorker,
  ];
}

/**
 * Close all workers (graceful shutdown)
 */
export async function closeAllWorkers() {
  await Promise.all([
    scheduledMessagesWorker.close(),
    scrapeJobsWorker.close(),
    analyticsWorker.close(),
    commerceEventsWorker.close(),
    gdprJobsWorker.close(),
    whatsappInboundWorker.close(),
  ]);
}

// Error handling
scheduledMessagesWorker.on('completed', (job) => {
  logger.info({ jobId: job.id }, '[Scheduled Message] Job completed');
  trackWorkerJob({ queue: 'scheduled-messages', jobId: job.id ?? '', status: 'completed' });
});

scheduledMessagesWorker.on('failed', (job, err) => {
  logger.error(
    err instanceof Error ? err : new Error(String(err)),
    `[Scheduled Message] Job ${job?.id} failed`
  );
  trackWorkerJob({ queue: 'scheduled-messages', jobId: job?.id ?? '', status: 'failed' });
});

scrapeJobsWorker.on('completed', (job) => {
  logger.info({ jobId: job.id }, '[Scrape] Job completed');
  trackWorkerJob({ queue: 'scrape-jobs', jobId: job.id ?? '', status: 'completed' });
});

scrapeJobsWorker.on('failed', (job, err) => {
  logger.error(
    err instanceof Error ? err : new Error(String(err)),
    `[Scrape] Job ${job?.id} failed`
  );
  trackWorkerJob({ queue: 'scrape-jobs', jobId: job?.id ?? '', status: 'failed' });
});

analyticsWorker.on('completed', (job) => {
  logger.info({ jobId: job.id }, '[Analytics] Job completed');
  trackWorkerJob({ queue: 'analytics', jobId: job.id ?? '', status: 'completed' });
});

analyticsWorker.on('failed', (job, err) => {
  logger.error(
    err instanceof Error ? err : new Error(String(err)),
    `[Analytics] Job ${job?.id} failed`
  );
  trackWorkerJob({ queue: 'analytics', jobId: job?.id ?? '', status: 'failed' });
});

commerceEventsWorker.on('completed', (job) => {
  logger.info({ jobId: job.id }, '[Commerce Event] Job completed');
  trackWorkerJob({ queue: 'commerce-events', jobId: job.id ?? '', status: 'completed' });
});

commerceEventsWorker.on('failed', (job, err) => {
  logger.error(
    err instanceof Error ? err : new Error(String(err)),
    `[Commerce Event] Job ${job?.id} failed`
  );
  trackWorkerJob({ queue: 'commerce-events', jobId: job?.id ?? '', status: 'failed' });
});

gdprJobsWorker.on('completed', (job) => {
  logger.info({ jobId: job.id }, '[GDPR Job] Job completed');
  trackWorkerJob({ queue: 'gdpr-jobs', jobId: job.id ?? '', status: 'completed' });
});

gdprJobsWorker.on('failed', (job, err) => {
  logger.error(
    err instanceof Error ? err : new Error(String(err)),
    `[GDPR Job] Job ${job?.id} failed`
  );
  trackWorkerJob({ queue: 'gdpr-jobs', jobId: job?.id ?? '', status: 'failed' });
});

whatsappInboundWorker.on('completed', (job) => {
  logger.info({ jobId: job.id }, '[WhatsApp Inbound] Job completed');
  trackWorkerJob({ queue: 'whatsapp-inbound', jobId: job.id ?? '', status: 'completed' });
});

whatsappInboundWorker.on('failed', (job, err) => {
  logger.error(
    err instanceof Error ? err : new Error(String(err)),
    `[WhatsApp Inbound] Job ${job?.id} failed`
  );
  trackWorkerJob({ queue: 'whatsapp-inbound', jobId: job?.id ?? '', status: 'failed' });
});
