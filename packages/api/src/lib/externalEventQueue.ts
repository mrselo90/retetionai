/**
 * Re-queueing stored external events whose queue job may never have been added.
 */
import { getSupabaseServiceClient, logger } from '@recete/shared';
import { addCommerceEventJob } from '../queues.js';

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
  idempotencyKey: string,
  delayMs = 0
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
    await addCommerceEventJob(
      { externalEventId: existing.id, merchantId: existing.merchant_id },
      { delayMs }
    );
    return 'queued';
  } catch (queueError) {
    logger.error(
      { queueError, externalEventId: existing.id },
      'Failed to re-queue unprocessed commerce event'
    );
    return 'error';
  }
}
