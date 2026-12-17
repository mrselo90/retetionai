/**
 * Order and User processor
 * Processes normalized events and upserts to orders/users tables
 */

import { automatedSendTime, getSupabaseServiceClient, logger } from '@recete/shared';
import { decryptPhone, encryptPhone } from './encryption.js';
import type { NormalizedEvent } from './events.js';
import { generateIdempotencyKey, normalizePhone } from './events.js';
import { cancelOrderMessages, scheduleOrderMessages } from './messageScheduler.js';
import { nextOrderStatus, queueDeliveryFallback } from './deliveryTiming.js';
import { scheduleMessage } from '../queues.js';
import { normalizeAndHashPhone } from './phoneLookup.js';
import { sendDeliveryTemplate } from './deliveryTemplateService.js';
import { invalidateMerchantOverviewCache } from './cache.js';
import {
  applyConsentDecision,
  shopifyConsentDecisionForOrder,
  type ConsentDecision,
} from './whatsappConsent.js';

/**
 * Process normalized event and upsert order/user
 */
export async function processNormalizedEvent(event: NormalizedEvent): Promise<{
  userId: string;
  orderId: string;
  created: boolean;
}> {
  const serviceClient = getSupabaseServiceClient();

  // Direct/manual callers may bypass the webhook ingestion path that persists external_events.
  // Shadow-write the normalized event so order-scoped product context (RAG) can resolve items later.
  try {
    const idempotencyKey = generateIdempotencyKey(
      event.source,
      event.event_type,
      event.external_order_id,
      event.occurred_at
    );

    const { error: shadowInsertError } = await serviceClient.from('external_events').insert({
      merchant_id: event.merchant_id,
      integration_id: event.integration_id ?? null,
      source: event.source,
      event_type: event.event_type,
      payload: event as any,
      idempotency_key: idempotencyKey,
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

  if (event.customer?.phone) {
    const { normalizedPhone, phoneLookupHash } = normalizeAndHashPhone(event.customer.phone);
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
  const consentDecision = await consentDecisionForEvent(event);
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

  if (existingOrder) {
    // Update existing order
    orderId = existingOrder.id;

    const updateData: any = {
      status: orderStatus,
      user_id: userId, // Update user_id in case it changed
    };

    if (becameDelivered && event.order?.delivered_at) {
      updateData.delivery_date = new Date(event.order.delivered_at);
    }

    await serviceClient.from('orders').update(updateData).eq('id', orderId);
  } else {
    // Create new order
    const { data: newOrder, error: orderError } = await serviceClient
      .from('orders')
      .insert({
        merchant_id: event.merchant_id,
        user_id: userId,
        external_order_id: event.external_order_id,
        status: orderStatus,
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

  // Shipped (Shopify): if the carrier never reports delivery, assume it later.
  if (orderStatus === 'shipped' && previousStatus !== 'shipped' && event.source === 'shopify') {
    try {
      await queueDeliveryFallback(event);
    } catch (error) {
      logger.error({ error, orderId }, 'Failed to queue the delivery fallback');
    }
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
  if (becameDelivered && event.order?.delivered_at) {
    const { data: user } = await serviceClient
      .from('users')
      .select('consent_status')
      .eq('id', userId)
      .eq('merchant_id', event.merchant_id)
      .single();

    if (user?.consent_status === 'opt_in') {
      try {
        const deliveryDate = new Date(event.order.delivered_at);
        await scheduleOrderMessages(orderId, event.merchant_id, deliveryDate);
        logger.info(
          { orderId, deliverySource: event.order?.delivery_source ?? 'event' },
          'Scheduled post-delivery messages for order'
        );
      } catch (error) {
        logger.error({ error, orderId }, 'Failed to schedule post-delivery messages');
        // Don't fail the order processing if message scheduling fails
      }
      // T+0 welcome: beauty consultant message with product usage instructions (worker builds prompt)
      const productIds = (event.items ?? [])
        .map((i) => i.external_product_id)
        .filter((id): id is string => Boolean(id));
      const productNames = (event.items ?? [])
        .map((i) => (typeof i.name === 'string' ? i.name.trim() : ''))
        .filter(Boolean);
      {
        try {
          // Automated, so it waits for the daytime send window.
          await scheduleMessage(
            {
              type: 'welcome',
              userId,
              orderId,
              merchantId: event.merchant_id,
              to: customerPhone,
              scheduledFor: automatedSendTime(new Date()).toISOString(),
              productIds: productIds.length > 0 ? productIds : undefined,
              productNames: productNames.length > 0 ? productNames : undefined,
            },
            `welcome-${orderId}`
          );
          logger.info({ orderId }, 'Queued T+0 welcome message for order');
        } catch (error) {
          logger.error({ error, orderId }, 'Failed to queue T+0 welcome message');
        }
      }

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
        'Skipped scheduling post-delivery messages: no marketing consent'
      );
    }
  }

  // Bust the merchant overview cache so the dashboard reflects the new order immediately
  void invalidateMerchantOverviewCache(event.merchant_id);

  return { userId, orderId, created };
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

async function consentDecisionForEvent(event: NormalizedEvent): Promise<ConsentDecision | null> {
  if (event.source === 'shopify') {
    if (!event.customer?.shopify_customer_id || !event.customer.phone) return null;
    return shopifyConsentDecisionForOrder({
      merchantId: event.merchant_id,
      shopifyCustomerId: event.customer.shopify_customer_id,
      phone: event.customer.phone,
    });
  }
  const status = event.consent_status;
  if (status === 'opt_in' || status === 'opt_out' || status === 'pending') {
    return { status, source: 'import', updatedAt: event.occurred_at || null };
  }
  return null;
}
