/**
 * Queue helpers for API
 * Functions to add jobs to queues from API endpoints
 */

import { Queue } from 'bullmq';
import { getRedisClient } from '@recete/shared';
import {
  QUEUE_NAMES,
  ScheduledMessageJobData,
  ScrapeJobData,
  AnalyticsJobData,
  GdprJobData,
  WhatsAppInboundJobData,
} from '@recete/shared';

type CommerceEventJobData = {
  externalEventId: string;
  merchantId: string;
};

const COMMERCE_EVENTS_QUEUE = 'commerce-events';

// Lazily create queue instances to avoid creating Redis connections at import time
let scheduledMessagesQueue: Queue<ScheduledMessageJobData> | null = null;
let scrapeJobsQueue: Queue<ScrapeJobData> | null = null;
let analyticsQueue: Queue<AnalyticsJobData> | null = null;
let commerceEventsQueue: Queue<CommerceEventJobData> | null = null;
let gdprJobsQueue: Queue<GdprJobData> | null = null;
let whatsappInboundQueue: Queue<WhatsAppInboundJobData> | null = null;

function getScheduledMessagesQueue() {
  if (!scheduledMessagesQueue) {
    scheduledMessagesQueue = new Queue<ScheduledMessageJobData>(QUEUE_NAMES.SCHEDULED_MESSAGES, {
      connection: getRedisClient(),
    });
  }
  return scheduledMessagesQueue;
}

function getScrapeJobsQueue() {
  if (!scrapeJobsQueue) {
    scrapeJobsQueue = new Queue<ScrapeJobData>(QUEUE_NAMES.SCRAPE_JOBS, {
      connection: getRedisClient(),
    });
  }
  return scrapeJobsQueue;
}

function getAnalyticsQueue() {
  if (!analyticsQueue) {
    analyticsQueue = new Queue<AnalyticsJobData>(QUEUE_NAMES.ANALYTICS, {
      connection: getRedisClient(),
    });
  }
  return analyticsQueue;
}

function getCommerceEventsQueue() {
  if (!commerceEventsQueue) {
    commerceEventsQueue = new Queue<CommerceEventJobData>(COMMERCE_EVENTS_QUEUE, {
      connection: getRedisClient(),
    });
  }
  return commerceEventsQueue;
}

function getGdprJobsQueue() {
  if (!gdprJobsQueue) {
    gdprJobsQueue = new Queue<GdprJobData>(QUEUE_NAMES.GDPR_JOBS, {
      connection: getRedisClient(),
    });
  }
  return gdprJobsQueue;
}

function getWhatsAppInboundQueue() {
  if (!whatsappInboundQueue) {
    whatsappInboundQueue = new Queue<WhatsAppInboundJobData>(QUEUE_NAMES.WHATSAPP_INBOUND, {
      connection: getRedisClient(),
    });
  }
  return whatsappInboundQueue;
}

/**
 * How long an API request waits for Redis to accept a job. The BullMQ
 * connection queues commands while Redis is down and retries them forever
 * (maxRetriesPerRequest: null, which BullMQ requires), so without a bound a
 * Redis outage hangs every request that enqueues something. Callers get an
 * error instead and use their own fallback (webhooks answer 5xx and are
 * redelivered; scheduled tasks are reconciled later).
 */
export const QUEUE_ADD_TIMEOUT_MS = 3_000;

export class QueueAddTimeoutError extends Error {
  constructor(queueName: string, timeoutMs: number) {
    super(`Queue ${queueName} did not accept the job within ${timeoutMs}ms (Redis unavailable?)`);
    this.name = 'QueueAddTimeoutError';
  }
}

export async function withQueueTimeout<T>(
  queueName: string,
  add: Promise<T>,
  timeoutMs: number = QUEUE_ADD_TIMEOUT_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new QueueAddTimeoutError(queueName, timeoutMs)), timeoutMs);
  });
  try {
    return await Promise.race([add, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    // The add may still land after we gave up; it must not surface as an
    // unhandled rejection either way.
    add.catch(() => undefined);
  }
}

/**
 * Retry and retention for scheduled messages. A transient WhatsApp bridge error
 * must not lose the message, so retry with backoff (the worker marks the task
 * failed only on the last attempt). Job data carries the decrypted phone
 * number, so it must not stay in Redis forever.
 */
export const SCHEDULED_MESSAGE_JOB_OPTIONS = {
  attempts: 5,
  backoff: {
    type: 'exponential' as const,
    delay: 30_000,
  },
  removeOnComplete: {
    age: 7 * 24 * 3600,
    count: 5000,
  },
  removeOnFail: {
    age: 7 * 24 * 3600,
  },
};

/**
 * Schedule a message to be sent at a specific time
 */
export async function scheduleMessage(data: ScheduledMessageJobData, stableJobId?: string) {
  const delay = Math.max(new Date(data.scheduledFor).getTime() - Date.now(), 0);
  const jobName = `message-${data.type}-${data.userId}`;
  const opts: typeof SCHEDULED_MESSAGE_JOB_OPTIONS & { delay: number; jobId?: string } = {
    ...SCHEDULED_MESSAGE_JOB_OPTIONS,
    delay,
  };

  // Stable jobId prevents duplicate BullMQ jobs on webhook replays
  if (stableJobId) {
    opts.jobId = stableJobId;
  }

  return await withQueueTimeout(
    QUEUE_NAMES.SCHEDULED_MESSAGES,
    getScheduledMessagesQueue().add(jobName, data, opts)
  );
}

/**
 * Add a scrape job to the queue
 */
export async function addScrapeJob(data: ScrapeJobData) {
  return await withQueueTimeout(
    QUEUE_NAMES.SCRAPE_JOBS,
    getScrapeJobsQueue().add(`scrape-${data.productId}`, data, {
      attempts: 5,
      backoff: {
        type: 'exponential',
        delay: 5000,
      },
    })
  );
}

/**
 * Add an analytics event to the queue
 */
export async function addAnalyticsEvent(data: AnalyticsJobData) {
  return await withQueueTimeout(
    QUEUE_NAMES.ANALYTICS,
    getAnalyticsQueue().add(`analytics-${data.eventType}-${Date.now()}`, data, {
      attempts: 2,
      removeOnComplete: {
        age: 24 * 3600, // Keep for 24 hours
        count: 500,
      },
    })
  );
}

/**
 * Add a commerce event processing job (processed after `delayMs` when given)
 */
export async function addCommerceEventJob(
  data: CommerceEventJobData,
  options: { delayMs?: number } = {}
) {
  return await withQueueTimeout(
    COMMERCE_EVENTS_QUEUE,
    getCommerceEventsQueue().add(`commerce-event-${data.externalEventId}`, data, {
      jobId: data.externalEventId,
      // A later check, e.g. the delivery fallback (deliveryTiming.ts).
      ...(options.delayMs ? { delay: options.delayMs } : {}),
      attempts: 5,
      backoff: {
        type: 'exponential',
        delay: 3000,
      },
      removeOnComplete: {
        age: 24 * 3600,
        count: 5000,
      },
      removeOnFail: {
        age: 7 * 24 * 3600,
      },
    })
  );
}

export async function addGdprJob(data: GdprJobData) {
  return await withQueueTimeout(
    QUEUE_NAMES.GDPR_JOBS,
    getGdprJobsQueue().add(`gdpr-job-${data.gdprJobId}`, data, {
      jobId: data.gdprJobId,
      attempts: 5,
      backoff: {
        type: 'exponential',
        delay: 3000,
      },
      removeOnComplete: {
        age: 7 * 24 * 3600,
        count: 2000,
      },
      removeOnFail: {
        age: 30 * 24 * 3600,
      },
    })
  );
}

/**
 * Add WhatsApp inbound event processing job
 */
export async function addWhatsAppInboundJob(data: WhatsAppInboundJobData) {
  return await withQueueTimeout(
    QUEUE_NAMES.WHATSAPP_INBOUND,
    getWhatsAppInboundQueue().add(`whatsapp-inbound-${data.inboundEventId}`, data, {
      jobId: data.inboundEventId,
      // A customer's message must not be lost to one failed send: the
      // processor answers 5xx on a retryable failure and is idempotent on
      // replay (whatsappInboundProcessor.ts), so retry with backoff.
      attempts: 4,
      backoff: {
        type: 'exponential',
        delay: 30_000,
      },
      removeOnComplete: {
        age: 24 * 3600,
        count: 2000,
      },
      removeOnFail: {
        age: 7 * 24 * 3600,
      },
    })
  );
}

/**
 * Get health stats for all queues
 */
export async function getQueueStats() {
  const [
    scheduledMsgCounts,
    scrapeJobsCounts,
    analyticsCounts,
    commerceEventCounts,
    gdprJobsCounts,
    whatsappInboundCounts,
  ] = await Promise.all([
    getScheduledMessagesQueue().getJobCounts(),
    getScrapeJobsQueue().getJobCounts(),
    getAnalyticsQueue().getJobCounts(),
    getCommerceEventsQueue().getJobCounts(),
    getGdprJobsQueue().getJobCounts(),
    getWhatsAppInboundQueue().getJobCounts(),
  ]);

  return {
    scheduledMessages: scheduledMsgCounts,
    scrapeJobs: scrapeJobsCounts,
    analytics: analyticsCounts,
    commerceEvents: commerceEventCounts,
    gdprJobs: gdprJobsCounts,
    whatsappInbound: whatsappInboundCounts,
  };
}
