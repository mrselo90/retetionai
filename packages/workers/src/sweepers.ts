/**
 * Maintenance sweep, every 10 minutes.
 *
 * 1. Inbound WhatsApp messages stuck in 'received' / 'queued' / 'processing'
 *    (the job was lost: Redis restarted, the enqueue after the insert failed,
 *    a worker died mid-job) are queued again. A customer who wrote must get an
 *    answer; reprocessing is idempotent (whatsappInboundProcessor.ts).
 *    Messages that failed on something that may clear (the line down longer
 *    than the queue's own retries) are tried again every half hour for a day.
 * 2. Scheduled check-ins whose queue job is missing are re-added through the
 *    API (it alone can decrypt the phone), with the same stable job id.
 *    Pending rows whose job already finished get the job's outcome.
 * 3. Stored order events that were never applied (their job was lost, or gave
 *    up during an outage) are queued again, a few times at growing intervals.
 * 4. Privacy requests (Shopify's data request / redact webhooks) that are not
 *    done. Shopify has its 200 and will not ask again, so they are retried
 *    until they succeed.
 */

import { Queue, Worker, type Job } from 'bullmq';
import {
  eventRetryDue,
  getRedisClient,
  getSupabaseServiceClient,
  isEventDue,
  logger,
  type GdprJobData,
  type WhatsAppInboundJobData,
} from '@recete/shared';
import { commerceEventsQueue, gdprJobsQueue, scheduledMessagesQueue, whatsappInboundQueue } from './queues.js';
import { getInternalApiBaseUrl } from './workers.js';

export const MAINTENANCE_QUEUE = 'maintenance';
const SWEEP_EVERY_MS = 10 * 60_000;

/** An inbound event untouched this long is considered stuck. */
const INBOUND_STUCK_AFTER_MS = 10 * 60_000;
/** Pause between tries of a failed one, and how many processing runs it gets. */
const INBOUND_FAILED_RETRY_MS = 30 * 60_000;
const INBOUND_MAX_ATTEMPTS = 50;
/** Older than this, an answer is no longer useful. */
const INBOUND_MAX_AGE_MS = 24 * 60 * 60_000;
/** Reconcile scheduled tasks due within this horizon. */
const TASK_HORIZON_MS = 7 * 24 * 60 * 60_000;

/** An order event not applied this long after it arrived is considered stuck. */
const EVENT_STUCK_AFTER_MS = 10 * 60_000;
/** Covers the delivery fallback, which is stored days before it is due. */
const EVENT_MAX_AGE_MS = 14 * 24 * 60 * 60_000;

/** A privacy request untouched this long is stuck; a failed one waits longer. */
const GDPR_STUCK_AFTER_MS = 10 * 60_000;
const GDPR_FAILED_RETRY_MS = 60 * 60_000;
/** From this many attempts on, a person has to look. */
const GDPR_ALERT_ATTEMPTS = 10;

type EventRow = { id: string; merchant_id: string; occurred_at: string | null };

const LIVE_STATES = new Set(['active', 'waiting', 'delayed', 'prioritized', 'waiting-children']);

/** Must match addWhatsAppInboundJob in packages/api/src/queues.ts. */
const INBOUND_JOB_OPTIONS = {
  attempts: 4,
  backoff: { type: 'exponential' as const, delay: 30_000 },
  removeOnComplete: { age: 24 * 3600, count: 2000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

/** Must match addGdprJob in packages/api/src/queues.ts. */
const GDPR_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 3000 },
  removeOnComplete: { age: 7 * 24 * 3600, count: 2000 },
  removeOnFail: { age: 30 * 24 * 3600 },
};

const connection = getRedisClient();
export const maintenanceQueue = new Queue(MAINTENANCE_QUEUE, { connection });

/** Is there a job for this id that will still run? */
async function liveJob(queue: Queue, jobId: string): Promise<{ job: Job | undefined; live: boolean }> {
  const job = await queue.getJob(jobId);
  if (!job) return { job: undefined, live: false };
  const state = await job.getState();
  return { job, live: LIVE_STATES.has(state) };
}

export async function sweepStuckInbound(now: Date = new Date()): Promise<number> {
  const supabase = getSupabaseServiceClient();
  const stuckBefore = new Date(now.getTime() - INBOUND_STUCK_AFTER_MS).toISOString();
  const failedBefore = new Date(now.getTime() - INBOUND_FAILED_RETRY_MS).toISOString();
  const notBefore = new Date(now.getTime() - INBOUND_MAX_AGE_MS).toISOString();
  const { data, error } = await supabase
    .from('whatsapp_inbound_events')
    .select('id, merchant_id, status')
    // A failed event with processed_at set failed for good (failInbound).
    .or(
      `and(status.in.(received,queued,processing),updated_at.lt."${stuckBefore}"),` +
        `and(status.eq.failed,processed_at.is.null,updated_at.lt."${failedBefore}")`
    )
    .lt('attempts', INBOUND_MAX_ATTEMPTS)
    .gte('received_at', notBefore)
    .order('received_at', { ascending: true })
    .limit(200);
  if (error) throw new Error(`Inbound sweep query failed: ${error.message}`);

  let requeued = 0;
  for (const row of (data ?? []) as Array<{ id: string; merchant_id: string; status: string }>) {
    const { job, live } = await liveJob(whatsappInboundQueue, row.id);
    if (live) continue;
    // A finished job with the same id would make add() a no-op.
    if (job) await job.remove().catch(() => undefined);
    await whatsappInboundQueue.add(
      `whatsapp-inbound-${row.id}`,
      { inboundEventId: row.id, merchantId: row.merchant_id } satisfies WhatsAppInboundJobData,
      { ...INBOUND_JOB_OPTIONS, jobId: row.id }
    );
    await supabase
      .from('whatsapp_inbound_events')
      .update({ status: 'queued', queued_at: now.toISOString(), updated_at: now.toISOString() })
      .eq('id', row.id);
    requeued++;
    logger.warn({ inboundEventId: row.id, merchantId: row.merchant_id, was: row.status }, '[Sweeper] Re-queued stuck inbound message');
  }
  return requeued;
}

type TaskRow = {
  id: string;
  merchant_id: string;
  user_id: string;
  order_id: string;
  task_type: string;
  execute_at: string;
  status: string;
};

async function requeueThroughApi(task: TaskRow): Promise<{ requeued?: boolean; reason?: string }> {
  const secret = process.env.INTERNAL_SERVICE_SECRET?.trim();
  if (!secret) throw new Error('INTERNAL_SERVICE_SECRET is required for the scheduled task reconciler');
  const res = await fetch(`${getInternalApiBaseUrl()}/api/events/scheduled-tasks/${task.id}/requeue`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Internal-Secret': secret,
      'X-Internal-Merchant-Id': task.merchant_id,
    },
    body: '{}',
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`requeue API answered ${res.status}`);
  return (await res.json().catch(() => ({}))) as { requeued?: boolean; reason?: string };
}

export async function reconcileScheduledTasks(now: Date = new Date()): Promise<{ requeued: number; settled: number }> {
  const supabase = getSupabaseServiceClient();
  const horizon = new Date(now.getTime() + TASK_HORIZON_MS).toISOString();
  const { data, error } = await supabase
    .from('scheduled_tasks')
    .select('id, merchant_id, user_id, order_id, task_type, execute_at, status')
    .not('order_id', 'is', null)
    .or(`and(status.eq.pending,execute_at.lte."${horizon}"),and(status.eq.failed,status_reason.eq.enqueue_failed)`)
    .order('execute_at', { ascending: true })
    .limit(500);
  if (error) throw new Error(`Scheduled task reconcile query failed: ${error.message}`);

  let requeued = 0;
  let settled = 0;
  for (const task of (data ?? []) as TaskRow[]) {
    try {
      const jobId = `${task.task_type}-${task.order_id}`;
      const { job, live } = await liveJob(scheduledMessagesQueue, jobId);
      if (live) continue;

      if (job && task.status === 'pending') {
        // The job ran to the end but the row never heard (a skip before
        // migration 055, or a failed status update). Record its outcome.
        const state = await job.getState();
        const result = (job.returnvalue ?? {}) as { success?: boolean; skipped?: boolean; reason?: string };
        const patch =
          state === 'failed'
            ? { status: 'failed', status_reason: 'job_failed' }
            : result.success
              ? { status: 'completed' }
              : { status: 'skipped', status_reason: result.reason ?? 'job_finished' };
        await supabase.from('scheduled_tasks').update(patch).eq('id', task.id).eq('status', 'pending');
        settled++;
        continue;
      }

      const outcome = await requeueThroughApi(task);
      if (outcome.requeued) {
        requeued++;
        logger.warn({ taskId: task.id, jobId, merchantId: task.merchant_id }, '[Sweeper] Re-added missing scheduled message job');
      }
    } catch (taskError) {
      logger.error({ err: taskError, taskId: task.id }, '[Sweeper] Could not reconcile scheduled task');
    }
  }
  return { requeued, settled };
}

export async function sweepUnprocessedEvents(now: Date = new Date()): Promise<number> {
  const supabase = getSupabaseServiceClient();
  const { data, error } = await supabase
    .from('external_events')
    .select('id, merchant_id, received_at, occurred_at:payload->>occurred_at')
    .is('processed_at', null)
    .in('source', ['shopify', 'manual'])
    .gte('received_at', new Date(now.getTime() - EVENT_MAX_AGE_MS).toISOString())
    .lt('received_at', new Date(now.getTime() - EVENT_STUCK_AFTER_MS).toISOString())
    // Leaves out fallbacks days ahead (a text comparison, so with a day's slack;
    // isEventDue below decides).
    .lte('payload->>occurred_at', new Date(now.getTime() + 24 * 60 * 60_000).toISOString())
    .order('received_at', { ascending: true })
    .limit(500);
  if (error) throw new Error(`Event sweep query failed: ${error.message}`);

  let requeued = 0;
  for (const row of (data ?? []) as unknown as EventRow[]) {
    if (!isEventDue(row.occurred_at, now)) continue;
    const { job, live } = await liveJob(commerceEventsQueue, row.id);
    if (live) continue;
    const sweeps = job ? (job.data as { sweeps?: number }).sweeps ?? 0 : 0;
    if (job && !eventRetryDue(sweeps, job.finishedOn, now)) continue;
    // A finished job with the same id would make add() a no-op.
    if (job) await job.remove();
    await commerceEventsQueue.add(
      `commerce-event-${row.id}`,
      { externalEventId: row.id, merchantId: row.merchant_id, sweeps: job ? sweeps + 1 : 0 },
      { jobId: row.id, removeOnFail: { age: 14 * 24 * 3600 } }
    );
    requeued++;
    logger.warn({ externalEventId: row.id, merchantId: row.merchant_id, sweeps }, '[Sweeper] Re-queued unprocessed order event');
  }
  return requeued;
}

type GdprJobRow = { id: string; merchant_id: string; job_type: string; status: string; attempts: number; updated_at: string };

export async function sweepGdprJobs(now: Date = new Date()): Promise<number> {
  const supabase = getSupabaseServiceClient();
  const { data, error } = await supabase
    .from('gdpr_jobs')
    .select('id, merchant_id, job_type, status, attempts, updated_at')
    .in('status', ['pending', 'processing', 'failed'])
    .lt('updated_at', new Date(now.getTime() - GDPR_STUCK_AFTER_MS).toISOString())
    .order('created_at', { ascending: true })
    .limit(200);
  if (error) throw new Error(`GDPR sweep query failed: ${error.message}`);

  let requeued = 0;
  for (const row of (data ?? []) as GdprJobRow[]) {
    if (row.status === 'failed' && now.getTime() - Date.parse(row.updated_at) < GDPR_FAILED_RETRY_MS) continue;
    const { job, live } = await liveJob(gdprJobsQueue, row.id);
    if (live) continue;
    // A finished job with the same id would make add() a no-op.
    if (job) await job.remove();
    await gdprJobsQueue.add(
      `gdpr-job-${row.id}`,
      { gdprJobId: row.id, merchantId: row.merchant_id } satisfies GdprJobData,
      { ...GDPR_JOB_OPTIONS, jobId: row.id }
    );
    requeued++;
    const details = { gdprJobId: row.id, merchantId: row.merchant_id, jobType: row.job_type, was: row.status, attempts: row.attempts };
    if (row.attempts >= GDPR_ALERT_ATTEMPTS) {
      logger.error(details, '[Sweeper] Privacy request keeps failing; needs a person');
    } else {
      logger.warn(details, '[Sweeper] Re-queued unfinished privacy request');
    }
  }
  return requeued;
}

export const maintenanceWorker = new Worker(
  MAINTENANCE_QUEUE,
  async () => {
    const inbound = await sweepStuckInbound().catch((err) => {
      logger.error({ err }, '[Sweeper] Inbound sweep failed');
      return -1;
    });
    const tasks = await reconcileScheduledTasks().catch((err) => {
      logger.error({ err }, '[Sweeper] Scheduled task reconcile failed');
      return null;
    });
    const events = await sweepUnprocessedEvents().catch((err) => {
      logger.error({ err }, '[Sweeper] Order event sweep failed');
      return -1;
    });
    const gdpr = await sweepGdprJobs().catch((err) => {
      logger.error({ err }, '[Sweeper] Privacy request sweep failed');
      return -1;
    });
    return { inboundRequeued: inbound, tasks, eventsRequeued: events, gdprRequeued: gdpr };
  },
  { connection, concurrency: 1 }
);

export async function scheduleMaintenance(): Promise<void> {
  await maintenanceQueue.upsertJobScheduler(
    'maintenance-sweep',
    { every: SWEEP_EVERY_MS },
    { name: 'sweep', data: {}, opts: { removeOnComplete: { count: 50 }, removeOnFail: { count: 50 } } }
  );
}

export async function closeMaintenance(): Promise<void> {
  await maintenanceWorker.close();
  await maintenanceQueue.close();
}
