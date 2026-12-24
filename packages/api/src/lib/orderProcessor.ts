/**
 * Order and User processor
 * Processes normalized events and upserts to orders/users tables
 */

import { getSupabaseServiceClient, logger } from '@recete/shared';
import { decryptPhone, encryptPhone } from './encryption.js';
import type { NormalizedEvent } from './events.js';
import { eventIdempotencyKey, normalizePhone } from './events.js';
import {
  cancelOrderMessages,
  MessageEnqueueError,
  scheduleOrderMessages,
  scheduleUserMessage,
  welcomeProducts,
} from './messageScheduler.js';
import { nextOrderStatus, queueDeliveryFallback } from './deliveryTiming.js';
import { normalizeAndHashPhone } from './phoneLookup.js';
import { sendDeliveryTemplate } from './deliveryTemplateService.js';
import { invalidateMerchantOverviewCache } from './cache.js';
import {
  applyConsentDecision,
  decisionForPhone,
  messagePhoneFor,
  shopifyConsentForOrder,
  type ConsentDecision,
} from './whatsappConsent.js';

/** Until the day-3 check-in the usage guide is still timely. */
const IMPORT_WELCOME_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Process normalized event and upsert order/user
 */
export async function processNormalizedEvent(event: NormalizedEvent): Promise<{
  userId: string;
  orderId: string;
  created: boolean;
  /** The welcome message is on its way (or stored, waiting for the queue). */
  welcomeScheduled: boolean;
}> {
  // The merchant's own test order (setup page), to a number they typed.
  const isTest = event.source === 'test';
  const serviceClient = getSupabaseServiceClient();

  // Direct/manual callers may bypass the webhook ingestion path that persists external_events.
  // Shadow-write the normalized event so order-scoped product context (RAG) can resolve items later.
  try {
    const idempotencyKey = eventIdempotencyKey(event);

    const { error: shadowInsertError } = await serviceClient.from('external_events').insert({
      merchant_id: event.merchant_id,
      integration_id: event.integration_id ?? null,
      source: event.source,
      event_type: event.event_type,
      payload: event as any,
      idempotency_key: idempotencyKey,
      // Being applied right now: the sweeper must not pick this copy up.
      processed_at: new Date().toISOString(),
    });

    if (shadowInsertError && shadowInsertError.code !== '23505') {
      logger.warn(
        {
          err: shadowInsertError,
          merchantId: event.merchant_id,
          externalOrderId: event.external_order_id,
        },
        'Failed to shadow-store normalized event'
      );
    }
  } catch (error) {
    logger.warn(
      { err: error, merchantId: event.merchant_id, externalOrderId: event.external_order_id },
      'Failed to shadow-store normalized event'
    );
  }

  // Step 1: Upsert user (by merchant_id + phone)
  let userId: string;
  // E.164, the form every message to this customer is sent to. Shopify's raw
  // value ("0532 123 45 67") is not a WhatsApp address.
  let customerPhone: string;

  // The customer's WhatsApp consent decides which of their numbers we message.
  const shopifyConsent =
    event.source === 'shopify' && event.customer?.shopify_customer_id
      ? await shopifyConsentForOrder({
          merchantId: event.merchant_id,
          shopifyCustomerId: event.customer.shopify_customer_id,
        })
      : null;
  const messagePhone = messagePhoneFor(event.customer?.phone, shopifyConsent);

  if (event.customer && messagePhone) {
    const { normalizedPhone, phoneLookupHash } = normalizeAndHashPhone(messagePhone);
    customerPhone = normalizedPhone;
    // Encrypt phone
    const encryptedPhone = encryptPhone(normalizedPhone);
    let existingUser: { id: string; phoneLookupHash?: string | null } | null = null;

    const { data: hashedUser, error: hashedLookupError } = await serviceClient
      .from('users')
      .select('id, phone_lookup_hash')
      .eq('merchant_id', event.merchant_id)
      .eq('phone_lookup_hash', phoneLookupHash)
      .single();

    if (!hashedLookupError && hashedUser) {
      existingUser = hashedUser as { id: string; phone_lookup_hash?: string | null };
    }

    // Backward compatibility for old rows without hash or before migration rollout.
    if (!existingUser) {
      const { data: merchantUsers } = await serviceClient
        .from('users')
        .select('id, phone, phone_lookup_hash')
        .eq('merchant_id', event.merchant_id)
        .limit(5000);

      for (const row of (merchantUsers || []) as Array<{
        id: string;
        phone: string;
        phone_lookup_hash?: string | null;
      }>) {
        try {
          const candidate = normalizePhone(decryptPhone(row.phone));
          if (candidate === normalizedPhone) {
            existingUser = { id: row.id, phoneLookupHash: row.phone_lookup_hash ?? null };
            // Best-effort hash backfill.
            if (!row.phone_lookup_hash) {
              void serviceClient
                .from('users')
                .update({ phone_lookup_hash: phoneLookupHash })
                .eq('id', row.id)
                .eq('merchant_id', event.merchant_id);
            }
            break;
          }
        } catch {
          continue;
        }
      }
    }

    if (existingUser) {
      userId = existingUser.id;

      // Update user name and consent when provided (sync from Shopify)
      const updatePayload: {
        name?: string;
        phone_lookup_hash?: string;
        email?: string | null;
        shopify_customer_id?: string | null;
      } = {};
      if (event.customer.name) updatePayload.name = event.customer.name;
      if (event.customer.email) updatePayload.email = event.customer.email;
      if (event.customer.shopify_customer_id)
        updatePayload.shopify_customer_id = event.customer.shopify_customer_id;
      if (!existingUser.phoneLookupHash) updatePayload.phone_lookup_hash = phoneLookupHash;
      if (Object.keys(updatePayload).length > 0) {
        await serviceClient.from('users').update(updatePayload).eq('id', userId);
      }
    } else {
      // Create new user. Two events for the same new customer can get here
      // at once (order created + paid webhooks); the unique index on
      // (merchant_id, phone_lookup_hash) (migration 053) lets one insert win
      // and the other picks up its row instead of creating a duplicate.
      const { data: newUser, error: userError } = await serviceClient
        .from('users')
        .insert({
          merchant_id: event.merchant_id,
          phone: encryptedPhone,
          phone_lookup_hash: phoneLookupHash,
          name: event.customer.name || null,
          email: event.customer.email || null,
          shopify_customer_id: event.customer.shopify_customer_id || null,
          // Consent is applied below, from its source, like for existing users.
          consent_status: 'pending',
        })
        .select('id')
        .single();

      if (userError) {
        if (userError.code !== '23505') {
          throw new Error(`Failed to create user: ${userError.message}`);
        }
        const { data: winner, error: reselectError } = await serviceClient
          .from('users')
          .select('id')
          .eq('merchant_id', event.merchant_id)
          .eq('phone_lookup_hash', phoneLookupHash)
          .maybeSingle();
        if (reselectError || !winner) {
          throw new Error(
            `Failed to create user: ${reselectError?.message ?? 'duplicate without a row to reuse'}`
          );
        }
        userId = winner.id;
      } else {
        userId = newUser.id;
      }
    }
  } else {
    // No phone provided - cannot create user
    throw new Error('Phone number is required to process event');
  }

  // Step 1b: WhatsApp consent. Shopify orders read the customer's WhatsApp
  // marketing consent for this number; imports carry their own value. Either
  // way decideConsentUpdate() keeps an opt-out unless a newer opt-in arrives,
  // so an order no longer undoes a STOP reply.
  const consentDecision = shopifyConsent
    ? decisionForPhone(shopifyConsent, customerPhone)
    : consentDecisionForEvent(event);
  if (consentDecision) {
    await applyConsentDecision(serviceClient, userId, event.merchant_id, consentDecision);
  }

  // Step 2: Upsert order (by merchant_id + external_order_id)
  const { data: existingOrder } = await serviceClient
    .from('orders')
    .select('id, status')
    .eq('merchant_id', event.merchant_id)
    .eq('external_order_id', event.external_order_id)
    .single();

  let orderId: string;
  let created = false;

  // Map event order status to order status
  const statusMap: Record<string, string> = {
    order_created: 'created',
    order_shipped: 'shipped',
    order_delivered: 'delivered',
    order_cancelled: 'cancelled',
    order_returned: 'returned',
    order_updated: event.order?.status || 'created',
  };

  // Late or repeated events never move an order back (deliveryTiming.ts).
  const previousStatus: string | null = existingOrder?.status ?? null;
  const orderStatus = nextOrderStatus(previousStatus, statusMap[event.event_type] || 'created');
  const becameDelivered = orderStatus === 'delivered' && previousStatus !== 'delivered';

  // Shipped (Shopify): if the carrier never reports delivery, assume it later.
  // Before the status is saved: a retry of this event only comes back here while
  // the order is not 'shipped' yet.
  if (orderStatus === 'shipped' && previousStatus !== 'shipped' && event.source === 'shopify') {
    await queueDeliveryFallback(event);
  }

  // The same for a delivery: the order becomes 'delivered' only once its
  // messages are stored, so a failure in between is retried, not lost.
  const startsMessages = becameDelivered && Boolean(event.order?.delivered_at);
  const savedStatus = startsMessages ? (previousStatus ?? 'shipped') : orderStatus;

  if (existingOrder) {
    // Update existing order
    orderId = existingOrder.id;

    const updateData: any = {
      status: savedStatus,
      user_id: userId, // Update user_id in case it changed
    };

    const { error: updateError } = await serviceClient.from('orders').update(updateData).eq('id', orderId);
    if (updateError) throw new Error(`Failed to update order: ${updateError.message}`);
  } else {
    // Create new order
    const { data: newOrder, error: orderError } = await serviceClient
      .from('orders')
      .insert({
        merchant_id: event.merchant_id,
        user_id: userId,
        external_order_id: event.external_order_id,
        status: savedStatus,
        delivery_date: event.order?.delivered_at ? new Date(event.order.delivered_at) : null,
      })
      .select('id')
      .single();

    if (orderError) {
      throw new Error(`Failed to create order: ${orderError.message}`);
    }

    orderId = newOrder.id;
    created = true;
  }

  // Cancelled or returned: drop any messages already scheduled for it.
  if ((orderStatus === 'cancelled' || orderStatus === 'returned') && previousStatus !== orderStatus) {
    try {
      await cancelOrderMessages(orderId, event.merchant_id);
    } catch (error) {
      logger.error({ error, orderId, orderStatus }, 'Failed to cancel messages for a cancelled or returned order');
    }
  }

  // Schedule post-delivery messages only when user has marketing consent (GDPR/KVKK),
  // once, when the order becomes delivered.
  let welcomeScheduled = false;
  if (startsMessages && event.order?.delivered_at) {
    const { data: user, error: consentError } = await serviceClient
      .from('users')
      .select('consent_status')
      .eq('id', userId)
      .eq('merchant_id', event.merchant_id)
      .single();

    if (consentError) throw new Error(`Failed to read consent: ${consentError.message}`);

    const mayMessage = isTest
      ? user?.consent_status !== 'opt_out'
      : user?.consent_status === 'opt_in';
    const deliveredAt = new Date(event.order.delivered_at);
    // An import can bring a store's whole history. Its old check-ins are skipped
    // as backdated; a guide for a parcel from months ago must not go out either.
    const tooOldToWelcome =
      event.source === 'manual' && Date.now() - deliveredAt.getTime() > IMPORT_WELCOME_MAX_AGE_MS;
    if (mayMessage && tooOldToWelcome) {
      logger.info({ orderId }, 'Imported order was delivered too long ago; no messages scheduled');
    } else if (mayMessage) {
      // A test shows the welcome message only, not check-ins two weeks later.
      if (!isTest) {
        const { failed } = await scheduleOrderMessages(orderId, event.merchant_id, deliveredAt);
        if (failed > 0) throw new Error(`Failed to store ${failed} check-in(s) for order ${orderId}`);
      }

      // T+0 welcome with the usage guide (the worker builds the text).
      try {
        await scheduleUserMessage({
          userId,
          orderId,
          merchantId: event.merchant_id,
          messageType: 'welcome',
          scheduledFor: new Date(),
          ...welcomeProducts(event.items),
          isTest,
        });
      } catch (error) {
        if (!(error instanceof MessageEnqueueError)) throw error;
        logger.error({ error, orderId }, 'Welcome message stored but not queued; the reconciler will add it');
      }
      welcomeScheduled = true;
      logger.info(
        { orderId, deliverySource: event.order?.delivery_source ?? 'event' },
        'Scheduled post-delivery messages for order'
      );

      // Delivery template (disabled until a WhatsApp provider is connected)
      {
        try {
          await sendDeliveryTemplate({
            merchantId: event.merchant_id,
            userId,
            orderId,
            customerPhone,
            customerFirstName: event.customer.name?.split(' ')[0] || '',
            locale: event.customer_locale,
            items: event.items ?? [],
          });
        } catch (error) {
          logger.error({ error, orderId }, 'Failed to send delivery template');
        }
      }
    } else {
      logger.info(
        { orderId, userId, consent_status: user?.consent_status ?? 'pending' },
        'Skipped scheduling post-delivery messages: no WhatsApp opt-in'
      );
    }
  }

  if (startsMessages) {
    // Only from the status this event found: a cancellation meanwhile stays.
    const { error: deliveredError } = await serviceClient
      .from('orders')
      .update({ status: 'delivered', delivery_date: new Date(event.order!.delivered_at!) })
      .eq('id', orderId)
      .eq('status', savedStatus);
    if (deliveredError) throw new Error(`Failed to mark order delivered: ${deliveredError.message}`);
  }

  // Bust the merchant overview cache so the dashboard reflects the new order immediately
  void invalidateMerchantOverviewCache(event.merchant_id);

  return { userId, orderId, created, welcomeScheduled };
}

/** A claim older than this is treated as abandoned by a crashed process. */
export const EXTERNAL_EVENT_CLAIM_TTL_MS = 10 * 60 * 1000;

type ServiceClient = ReturnType<typeof getSupabaseServiceClient>;

/**
 * Atomically claim an external event for processing (migration 053). Only
 * one caller wins: the update matches only while the event is unprocessed and
 * unclaimed, or its claim has expired. The queue job and the batch processor
 * used to be able to apply the same event at the same time.
 */
export async function claimExternalEvent(
  client: ServiceClient,
  eventId: string,
  merchantId: string,
  now: Date = new Date()
): Promise<boolean> {
  const expired = new Date(now.getTime() - EXTERNAL_EVENT_CLAIM_TTL_MS).toISOString();
  const { data, error } = await client
    .from('external_events')
    .update({ processing_started_at: now.toISOString() })
    .eq('id', eventId)
    .eq('merchant_id', merchantId)
    .is('processed_at', null)
    .or(`processing_started_at.is.null,processing_started_at.lt."${expired}"`)
    .select('id');
  if (error) throw new Error(`Failed to claim event ${eventId}: ${error.message}`);
  return Array.isArray(data) && data.length > 0;
}

/** Give a claim back after a failure, so the next retry can take it at once. */
export async function releaseExternalEventClaim(
  client: ServiceClient,
  eventId: string,
  merchantId: string
): Promise<void> {
  const { error } = await client
    .from('external_events')
    .update({ processing_started_at: null })
    .eq('id', eventId)
    .eq('merchant_id', merchantId)
    .is('processed_at', null);
  if (error) {
    logger.warn({ error, eventId }, 'Failed to release external event claim');
  }
}

/**
 * Process events from external_events table (worker function)
 * Processes unprocessed events and creates/updates orders and users
 */
export async function processExternalEvents(limit: number = 100): Promise<{
  processed: number;
  errors: number;
}> {
  const serviceClient = getSupabaseServiceClient();

  // Fetch only unprocessed events (processed_at IS NULL)
  const { data: events, error: fetchError } = await serviceClient
    .from('external_events')
    .select('id, merchant_id, integration_id, source, event_type, payload, received_at')
    .is('processed_at', null)
    .order('received_at', { ascending: true })
    .limit(limit);

  if (fetchError) {
    throw new Error(`Failed to fetch events: ${fetchError.message}`);
  }

  if (!events || events.length === 0) {
    return { processed: 0, errors: 0 };
  }

  let processed = 0;
  let errors = 0;

  for (const event of events) {
    // A delivery fallback is stored days ahead; it is not due yet.
    if (Date.parse((event.payload as NormalizedEvent)?.occurred_at) > Date.now()) continue;
    let claimed = false;
    try {
      // The queue job may be processing it right now.
      claimed = await claimExternalEvent(serviceClient, event.id, event.merchant_id);
      if (!claimed) continue;

      const normalizedEvent = event.payload as NormalizedEvent;
      normalizedEvent.merchant_id = event.merchant_id;
      normalizedEvent.integration_id = event.integration_id;
      normalizedEvent.source = event.source;

      await processNormalizedEvent(normalizedEvent);

      // Mark as processed so it is never re-processed on the next run
      await serviceClient
        .from('external_events')
        .update({ processed_at: new Date().toISOString() })
        .eq('id', event.id);

      processed++;
    } catch (error) {
      console.error(`Error processing event ${event.id}:`, error);
      if (claimed) await releaseExternalEventClaim(serviceClient, event.id, event.merchant_id);
      errors++;
      // Continue processing other events
    }
  }

  return { processed, errors };
}

function consentDecisionForEvent(event: NormalizedEvent): ConsentDecision | null {
  // Shopify orders read consent from Shopify. A merchant's test is not the
  // customer's opt-in: it must not be stored as one, or undo a STOP.
  if (event.source === 'shopify' || event.source === 'test') return null;
  const status = event.consent_status;
  if (status === 'opt_in' || status === 'opt_out' || status === 'pending') {
    return { status, source: 'import', updatedAt: event.occurred_at || null };
  }
  return null;
}
