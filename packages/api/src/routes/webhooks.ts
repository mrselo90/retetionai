/**
 * Webhook ingestion routes
 * Receive events from Shopify and manual sources
 */

import { Hono } from 'hono';
import { findShopifyIntegration } from '../lib/shopifyIntegrationLookup.js';
import {
  getShopifyAccessToken,
  getSupabaseServiceClient,
  logger,
  unlinkWhatsAppBestEffort,
} from '@recete/shared';
import { syncShopifyWhatsAppConsent } from '../lib/whatsappConsent.js';
import { verifyShopifyHmac } from '../lib/shopify.js';
import { addCommerceEventJob } from '../queues.js';
import {
  normalizeShopifyEvent,
  generateIdempotencyKey,
  type NormalizedEvent,
} from '../lib/events.js';
import { handleShopifyBillingWebhook } from '../lib/shopifyBilling.js';
import { handleFulfillmentEventWebhook } from '../lib/deliveryTiming.js';
import * as crypto from 'crypto';
import { webhookRateLimitMiddleware } from '../middleware/rateLimit.js';

const webhooks = new Hono();

function isValidBase64Hmac(expectedBase64: string, receivedBase64: string): boolean {
  const expected = Buffer.from(expectedBase64, 'utf8');
  const received = Buffer.from(receivedBase64, 'utf8');

  if (expected.length !== received.length) {
    return false;
  }

  return crypto.timingSafeEqual(expected, received);
}

// Only events this recent are re-queued on a duplicate delivery. Shopify's
// retries land well inside it, and rows from before processed_at was written
// by the worker (all still NULL) aren't processed a second time.
const REQUEUE_WINDOW_MS = 24 * 3600 * 1000;

/**
 * A duplicate delivery of a stored event: queue it again unless it was
 * already processed (or is too old to be a retry of a failed delivery).
 */
export async function requeueUnprocessedEvent(
  serviceClient: ReturnType<typeof getSupabaseServiceClient>,
  idempotencyKey: string
): Promise<'queued' | 'already_processed' | 'error'> {
  const { data: existing, error } = await serviceClient
    .from('external_events')
    .select('id, merchant_id, processed_at, received_at')
    .eq('idempotency_key', idempotencyKey)
    .maybeSingle();

  if (error) {
    logger.error({ error, idempotencyKey }, 'Failed to read duplicate external event');
    return 'error';
  }
  if (!existing || existing.processed_at) return 'already_processed';

  const receivedAt = existing.received_at ? new Date(existing.received_at).getTime() : NaN;
  if (Number.isFinite(receivedAt) && Date.now() - receivedAt > REQUEUE_WINDOW_MS) {
    return 'already_processed';
  }

  try {
    await addCommerceEventJob({
      externalEventId: existing.id,
      merchantId: existing.merchant_id,
    });
    return 'queued';
  } catch (queueError) {
    logger.error(
      { queueError, externalEventId: existing.id },
      'Failed to re-queue unprocessed commerce event'
    );
    return 'error';
  }
}

/**
 * Shopify webhook endpoint
 * POST /webhooks/commerce/shopify
 * Receives webhooks from Shopify (orders/create, orders/fulfilled, etc.)
 */
webhooks.post('/commerce/shopify', webhookRateLimitMiddleware, async (c) => {
  try {
    // Get Shopify webhook headers
    const shop = c.req.header('x-shopify-shop-domain');
    const topic = c.req.header('x-shopify-topic');
    const hmac = c.req.header('x-shopify-hmac-sha256');

    if (!shop || !topic || !hmac) {
      return c.json({ error: 'Missing Shopify webhook headers' }, 400);
    }

    // Get raw body for HMAC verification
    const rawBody = await c.req.text();
    const body = JSON.parse(rawBody);

    // Verify HMAC — fail closed if secret is not configured
    const webhookSecret = process.env.SHOPIFY_API_SECRET?.trim();
    if (!webhookSecret) {
      return c.json({ error: 'Webhook verification not configured' }, 500);
    }
    const calculatedHmac = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBody, 'utf8')
      .digest('base64');

    if (!isValidBase64Hmac(calculatedHmac, hmac)) {
      return c.json({ error: 'Invalid HMAC signature' }, 401);
    }

    const serviceClient = getSupabaseServiceClient();
    const { integration, error: lookupError } = await findShopifyIntegration(serviceClient, shop, {
      activeOnly: true,
    });

    // A failed lookup used to be indistinguishable from "no such shop" and got a
    // 404 — which Shopify does not retry. Every order, uninstall and billing
    // webhook from a shop with duplicate rows was dropped that way (146 seen in
    // the logs). A 500 gets retried with backoff, so a transient DB problem no
    // longer costs an event.
    if (lookupError) {
      logger.error({ lookupError, shop, topic }, 'Shopify integration lookup failed for webhook');
      return c.json({ error: 'Integration lookup failed' }, 500);
    }

    if (!integration) {
      return c.json({ error: 'Integration not found for shop' }, 404);
    }

    // Handle App Uninstall — Shopify App Store zorunlu gereksinim
    // Mağaza uygulamayı kaldırdığında entegrasyonu deaktive et ve aboneliği iptal et
    if (topic === 'app/uninstalled') {
      try {
        const merchantId = integration.merchant_id;
        logger.info(
          { shop, merchantId },
          '[Uninstall] Mağaza uygulamayı kaldırdı. Entegrasyon ve abonelik deaktive ediliyor.'
        );

        // Any failed step answers 500 so Shopify redelivers the webhook. The
        // integration is marked uninstalled last: the lookup above only finds
        // active integrations, so a retry after a partial failure must still
        // see it as active to finish the job. Every step is safe to repeat.

        // 1. Merchant aboneliğini iptal et
        const { error: merchError } = await serviceClient
          .from('merchants')
          .update({
            subscription_status: 'cancelled',
            cancelled_at: new Date().toISOString(),
          })
          .eq('id', merchantId);

        if (merchError) {
          logger.error(
            { merchError, shop, merchantId },
            '[Uninstall] Merchant abonelik durumu güncellenemedi.'
          );
          return c.json({ error: 'Failed to process app uninstall' }, 500);
        }

        // 2. Pending messages stop. scheduled_tasks carries merchant_id
        // (migration 037), so no need to list the merchant's users first.
        const { error: tasksError } = await serviceClient
          .from('scheduled_tasks')
          .update({ status: 'cancelled' })
          .eq('merchant_id', merchantId)
          .eq('status', 'pending');

        if (tasksError) {
          logger.error(
            { tasksError, shop, merchantId },
            '[Uninstall] Scheduled tasks could not be cancelled.'
          );
          return c.json({ error: 'Failed to process app uninstall' }, 500);
        }

        // A store that removed the app keeps no linked WhatsApp session with us.
        if (!(await unlinkWhatsAppBestEffort(merchantId))) {
          logger.warn({ shop, merchantId }, '[Uninstall] WhatsApp session could not be unlinked.');
        }

        // 3. Entegrasyonu "uninstalled" olarak işaretle
        const { error: intError } = await serviceClient
          .from('integrations')
          .update({
            status: 'uninstalled',
            updated_at: new Date().toISOString(),
          })
          .eq('id', integration.id);

        if (intError) {
          logger.error({ intError, shop, merchantId }, '[Uninstall] Entegrasyon güncellenemedi.');
          return c.json({ error: 'Failed to process app uninstall' }, 500);
        }

        logger.info({ shop, merchantId }, '[Uninstall] Mağaza başarıyla deaktive edildi.');
        return c.json({ message: 'App uninstall processed' }, 200);
      } catch (err) {
        logger.error({ err, shop }, '[Uninstall] app/uninstalled webhook işlenirken hata oluştu.');
        return c.json({ error: 'Failed to process app uninstall' }, 500);
      }
    }

    // Handle App Subscriptions (Shopify Billing)
    if (topic === 'app_subscriptions/update') {
      try {
        const appSubscription = body?.app_subscription;
        if (!appSubscription) {
          return c.json({ error: 'Missing app_subscription in payload' }, 400);
        }

        const graphqlId: string = appSubscription.admin_graphql_api_id;
        const status: string = appSubscription.status;

        if (!graphqlId || !status) {
          return c.json({ error: 'Missing id or status in app_subscription' }, 400);
        }

        // Extract numeric charge ID from GraphQL ID (e.g. gid://shopify/AppSubscription/12345)
        const chargeIdMatch = graphqlId.match(/\d+$/);
        const chargeId = chargeIdMatch ? chargeIdMatch[0] : graphqlId;

        // The name tells add-on charges ("Add-on: ...") apart from the plan.
        await handleShopifyBillingWebhook(integration.merchant_id, chargeId, status, {
          subscriptionName: typeof appSubscription.name === 'string' ? appSubscription.name : null,
        });
        return c.json({ message: 'App subscription updating processed successfully' }, 200);
      } catch (err) {
        logger.error({ err, shop }, 'Error processing Shopify app_subscription webhook');
        return c.json({ error: 'Failed to process app subscription update' }, 500);
      }
    }

    // WhatsApp marketing consent changed in Shopify (merchant edit, another app,
    // the thank-you page opt-in). Re-read it rather than trusting the payload
    // shape, and apply it to the customers we know.
    if (topic === 'customers_whats_app_marketing_consent/update') {
      const customerId = body?.customer_id ?? body?.id ?? body?.customer?.id;
      if (!customerId) {
        return c.json({ error: 'Missing customer id' }, 400);
      }
      try {
        const credentials = await getShopifyAccessToken(integration);
        const result = await syncShopifyWhatsAppConsent({
          merchantId: integration.merchant_id,
          shop: credentials.shop,
          accessToken: credentials.accessToken,
          shopifyCustomerId: String(customerId),
        });
        return c.json({ message: 'WhatsApp consent synced', ...result }, 200);
      } catch (err) {
        logger.error(
          { err: err instanceof Error ? err.message : String(err), shop },
          'Failed to sync WhatsApp consent from Shopify'
        );
        // 5xx so Shopify retries.
        return c.json({ error: 'Failed to sync WhatsApp consent' }, 500);
      }
    }

    // A carrier (or the merchant) reported shipment progress. 'delivered'
    // starts the post-delivery flow (lib/deliveryTiming.ts); other statuses
    // are acknowledged and ignored.
    if (topic === 'fulfillment_events/create') {
      try {
        const { result } = await handleFulfillmentEventWebhook({ integration, body });
        return c.json({ message: 'Fulfillment event processed', result }, 200);
      } catch (err) {
        logger.error(
          { err: err instanceof Error ? err.message : String(err), shop },
          'Failed to process fulfillment event'
        );
        // 5xx so Shopify retries.
        return c.json({ error: 'Failed to process fulfillment event' }, 500);
      }
    }

    // Normalize event (for standard commerce webhooks)
    const normalizedEvent = normalizeShopifyEvent(
      integration.merchant_id,
      integration.id,
      body,
      topic
    );

    if (!normalizedEvent) {
      return c.json({ error: 'Failed to normalize event' }, 400);
    }

    // Generate idempotency key
    const idempotencyKey = generateIdempotencyKey(
      normalizedEvent.source,
      normalizedEvent.event_type,
      normalizedEvent.external_order_id,
      normalizedEvent.occurred_at,
      body.id?.toString()
    );

    // Store in external_events (with idempotency)
    const { data: insertedEvent, error: insertError } = await serviceClient
      .from('external_events')
      .insert({
        merchant_id: normalizedEvent.merchant_id,
        integration_id: normalizedEvent.integration_id,
        source: normalizedEvent.source,
        event_type: normalizedEvent.event_type,
        payload: normalizedEvent as any,
        idempotency_key: idempotencyKey,
      })
      .select()
      .single();

    // Handle duplicate (idempotency key conflict)
    if (insertError) {
      // Check if it's a duplicate key error
      if (insertError.code === '23505') {
        // Unique constraint violation (duplicate). The row may have been stored
        // by a delivery whose queueing failed (it answered 500, so Shopify
        // retried); that event was never processed. Queue it again — the
        // stable job id (event id) keeps a job that already exists from running twice.
        const requeue = await requeueUnprocessedEvent(serviceClient, idempotencyKey);
        if (requeue === 'error') {
          return c.json({ error: 'Failed to queue event' }, 500);
        }
        if (requeue === 'queued') {
          return c.json({ message: 'Event already stored; queued for processing' }, 200);
        }
        return c.json({ message: 'Event already processed (idempotent)' }, 200);
      }
      return c.json({ error: 'Failed to store event' }, 500);
    }

    try {
      await addCommerceEventJob({
        externalEventId: insertedEvent.id,
        merchantId: normalizedEvent.merchant_id,
      });
    } catch (queueError) {
      logger.error(
        { queueError, shop, externalEventId: insertedEvent.id },
        'Failed to enqueue commerce event'
      );
      return c.json({ error: 'Failed to queue event' }, 500);
    }

    return c.json({
      message: 'Event received, stored, and queued',
      eventType: normalizedEvent.event_type,
      idempotencyKey,
    });
  } catch (error) {
    logger.error({ error }, 'Webhook processing error');
    return c.json(
      {
        error: 'Internal server error',
      },
      500
    );
  }
});

/**
 * Generic commerce event endpoint (manual push)
 * POST /webhooks/commerce/event
 * Accepts normalized events from merchants (API push or manual webhook)
 */
webhooks.post('/commerce/event', async (c) => {
  return c.json(
    {
      error: 'Manual commerce webhook API-key ingestion has been removed',
      message: 'Use Shopify webhooks (HMAC-verified) or an internal ingestion endpoint.',
    },
    410
  );
});

export default webhooks;
