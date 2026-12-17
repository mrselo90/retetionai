/**
 * Event processing routes
 * Manual trigger for processing external events
 */

import { Context, Hono, Next } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import { getSupabaseServiceClient, logger } from '@recete/shared';
import {
  claimExternalEvent,
  processExternalEvents,
  processNormalizedEvent,
  releaseExternalEventClaim,
} from '../lib/orderProcessor.js';
import { requeueScheduledTask } from '../lib/messageScheduler.js';
import { matchesAnySecret } from '../lib/safeCompare.js';

const events = new Hono();

async function requireInternalSecretOrSuperAdmin(c: Context, next: Next) {
  const providedSecret = c.req.header('X-Internal-Secret')?.trim() || '';

  // Internal service path: allow with valid shared secret (accept either configured secret)
  if (providedSecret) {
    const validSecrets = [
      process.env.INTERNAL_SERVICE_SECRET?.trim(),
      process.env.PLATFORM_INTERNAL_SECRET?.trim(),
    ].filter((s): s is string => Boolean(s));

    if (validSecrets.length === 0) {
      return c.json({ error: 'Internal auth is not configured' }, 500);
    }
    if (!matchesAnySecret(providedSecret, validSecrets)) {
      return c.json({ error: 'Forbidden: Invalid internal secret' }, 403);
    }

    // Resolve merchant from header — required for all internal callers
    const merchantIdHeader = c.req.header('X-Internal-Merchant-Id')?.trim() || '';
    if (!merchantIdHeader || merchantIdHeader === 'internal-system') {
      return c.json({ error: 'Forbidden: X-Internal-Merchant-Id is required for event processing' }, 403);
    }

    c.set('authMethod', 'internal');
    c.set('merchantId', merchantIdHeader);
    c.set('user', { merchantId: merchantIdHeader, authMethod: 'internal' });
    return await next();
  }

  // Fallback path: require normal auth first
  let authPassed = false;
  const authResult = await authMiddleware(c, async () => {
    authPassed = true;
  });
  if (!authPassed) {
    return authResult;
  }

  const merchantId = c.get('merchantId');
  if (!merchantId) {
    return c.json({ error: 'Unauthorized: Missing authentication context' }, 401);
  }

  // Require super admin for queue-wide processing
  const supabase = getSupabaseServiceClient();
  const { data: merchant, error } = await supabase
    .from('merchants')
    .select('is_super_admin')
    .eq('id', merchantId)
    .single();

  if (error || !merchant) {
    return c.json({ error: 'Forbidden: Cannot verify admin status' }, 403);
  }

  if (merchant.is_super_admin !== true) {
    return c.json({ error: 'Forbidden: Requires Super Admin or internal secret' }, 403);
  }

  return await next();
}

/**
 * Process external events (manual trigger)
 * POST /api/events/process
 * Processes unprocessed events from external_events table
 */
events.post('/process', requireInternalSecretOrSuperAdmin, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as { limit?: unknown };
    const limit = typeof body.limit === 'number' && Number.isFinite(body.limit) ? body.limit : 100;

    const result = await processExternalEvents(limit);

    return c.json({
      message: 'Event processing completed',
      processed: result.processed,
      errors: result.errors,
    });
  } catch (error) {
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

/**
 * Process a single stored external event by id
 * POST /api/events/:id/process
 */
events.post('/:id/process', requireInternalSecretOrSuperAdmin, async (c) => {
  const eventId = c.req.param('id') ?? '';
  // merchantId is always a real tenant ID after requireInternalSecretOrSuperAdmin
  const resolvedMerchantId = c.get('merchantId') as string;
  const supabase = getSupabaseServiceClient();
  let claimed = false;
  try {
    // Always scope by merchant_id to prevent cross-tenant access
    const { data: eventRow, error } = await supabase
      .from('external_events')
      .select('id, merchant_id, payload, processed_at')
      .eq('id', eventId)
      .eq('merchant_id', resolvedMerchantId)
      .single();

    if (error || !eventRow?.payload) {
      return c.json({ error: 'Event not found' }, 404);
    }

    // A redelivered job for an event already applied: nothing to do.
    if (eventRow.processed_at) {
      return c.json({ message: 'Event already processed', eventId: eventRow.id, alreadyProcessed: true });
    }

    // Another worker (or the batch processor) holds it. 409 makes the queue
    // retry; by then it is processed, or its claim was released on failure.
    claimed = await claimExternalEvent(supabase, eventRow.id, resolvedMerchantId);
    if (!claimed) {
      return c.json({ error: 'Event is being processed', eventId: eventRow.id }, 409);
    }

    await processNormalizedEvent(eventRow.payload as any);

    // Mark it processed: a duplicate Shopify delivery re-queues the event only
    // while processed_at is NULL (routes/webhooks.ts).
    const { error: markError } = await supabase
      .from('external_events')
      .update({ processed_at: new Date().toISOString() })
      .eq('id', eventRow.id)
      .eq('merchant_id', resolvedMerchantId);
    if (markError) {
      // Processing succeeded; failing the job here would only run it again.
      logger.warn({ markError, eventId: eventRow.id }, 'Failed to mark external event processed');
    }

    return c.json({
      message: 'Event processed',
      eventId: eventRow.id,
      merchantId: eventRow.merchant_id,
    });
  } catch (error) {
    if (claimed) await releaseExternalEventClaim(supabase, eventId, resolvedMerchantId);
    logger.error({ error, eventId }, 'Failed to process external event');
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

/**
 * Re-add the queue job of a scheduled task whose job is missing. Called by the
 * workers' reconciler (packages/workers, sweepers.ts), which can't decrypt the
 * customer's phone itself.
 * POST /api/events/scheduled-tasks/:id/requeue
 */
events.post('/scheduled-tasks/:id/requeue', requireInternalSecretOrSuperAdmin, async (c) => {
  const taskId = c.req.param('id') ?? '';
  const merchantId = c.get('merchantId') as string;
  try {
    const result = await requeueScheduledTask(taskId, merchantId);
    return c.json(result, result.reason === 'not_found' ? 404 : 200);
  } catch (error) {
    logger.error({ error, taskId, merchantId }, 'Failed to requeue scheduled task');
    return c.json({ error: 'Internal server error' }, 500);
  }
});

export default events;
