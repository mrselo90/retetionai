/**
 * WhatsApp webhook and message routes
 */

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import { requireActiveSubscription } from '../middleware/billingMiddleware.js';
import { sendWhatsAppMessage, getEffectiveWhatsAppCredentials } from '../lib/whatsapp.js';
import { getSupabaseServiceClient, logger } from '@recete/shared';
import { findUserByPhone } from '../lib/conversation.js';
import { processWhatsAppInboundEvent } from '../lib/whatsappInboundProcessor.js';

// The Twilio/Meta webhook receivers (GET/POST /webhooks/whatsapp and
// /api/whatsapp/webhooks/whatsapp) were removed with those providers. Inbound
// messages are processed from whatsapp_inbound_events by the endpoint below,
// whichever provider fills that table in future.
const whatsapp = new Hono();

/**
 * Internal queue worker processing endpoint
 * POST /api/whatsapp/inbound-events/:id/process
 */
whatsapp.post('/inbound-events/:id/process', authMiddleware, async (c) => {
  const authMethod = c.get('authMethod') as string | undefined;
  if (authMethod !== 'internal') {
    return c.json({ error: 'Forbidden: internal auth required' }, 403);
  }

  const inboundEventId = c.req.param('id');
  const merchantId = c.get('merchantId') as string;
  if (!inboundEventId) {
    return c.json({ error: 'inbound event id is required' }, 400);
  }

  try {
    const result = await processWhatsAppInboundEvent(inboundEventId, merchantId);
    if (result.retry) {
      // The queue retries the job with backoff; a replay never answers twice.
      return c.json({ ok: false, result, retry: true }, 503);
    }
    return c.json({ ok: true, result }, 200);
  } catch (error) {
    logger.error({ error, inboundEventId, merchantId }, 'Failed to process inbound event');
    return c.json(
      {
        ok: false,
        error: 'Internal server error',
      },
      500
    );
  }
});

/**
 * Send WhatsApp message (authenticated)
 * POST /api/whatsapp/send
 */
whatsapp.post('/send', authMiddleware, async (c) => {
  const merchantId = c.get('merchantId') as string;
  const body = (await c.req.json().catch(() => null)) as {
    to?: unknown;
    text?: unknown;
    preview_url?: unknown;
  } | null;

  const to = typeof body?.to === 'string' ? body.to.trim() : '';
  const text = typeof body?.text === 'string' ? body.text : '';
  if (!to || !text.trim()) {
    return c.json({ error: 'to and text are required' }, 400);
  }

  // Sends go out from the merchant's own linked number, so this must not be an
  // open relay: only the merchant's own customers who opted in may be messaged.
  const recipient = await findUserByPhone(to, merchantId);
  if (!recipient) {
    return c.json({ error: 'Recipient is not a customer of this store' }, 403);
  }
  const { data: user, error: userError } = await getSupabaseServiceClient()
    .from('users')
    .select('consent_status')
    .eq('id', recipient.userId)
    .eq('merchant_id', merchantId)
    .maybeSingle();
  if (userError) {
    logger.error({ err: userError, merchantId }, 'Failed to load recipient consent');
    return c.json({ error: 'Internal server error' }, 500);
  }
  if ((user as { consent_status?: string } | null)?.consent_status !== 'opt_in') {
    return c.json({ error: 'Recipient has not opted in to WhatsApp messages' }, 403);
  }

  // Get WhatsApp credentials
  const credentials = await getEffectiveWhatsAppCredentials(merchantId);

  if (!credentials) {
    return c.json(
      {
        error: 'WhatsApp not configured',
        message: 'No WhatsApp provider is connected',
      },
      400
    );
  }

  // Send message
  const result = await sendWhatsAppMessage(
    {
      to,
      text,
      preview_url: body?.preview_url === true,
    },
    credentials
  );

  if (!result.success) {
    logger.warn(
      { merchantId, userId: recipient.userId, error: result.error },
      'Manual WhatsApp send failed'
    );
    return c.json({ error: 'Failed to send message' }, 500);
  }

  return c.json({
    message: 'Message sent successfully',
    messageId: result.messageId,
  });
});

/**
 * Test WhatsApp connection
 * GET /api/whatsapp/test
 */
whatsapp.get('/test', authMiddleware, requireActiveSubscription as any, async (c) => {
  const merchantId = c.get('merchantId');

  const credentials = await getEffectiveWhatsAppCredentials(merchantId);

  if (!credentials) {
    return c.json(
      {
        configured: false,
        message: 'WhatsApp credentials not found',
      },
      200
    );
  }

  return c.json({
    configured: true,
    provider: credentials.provider,
    phoneNumberDisplay: credentials.phoneNumberDisplay ?? null,
  });
});

export default whatsapp;
