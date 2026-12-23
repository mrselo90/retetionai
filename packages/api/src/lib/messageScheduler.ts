/**
 * Message scheduling utilities
 * Schedule WhatsApp messages for post-purchase care
 */

import {
  automatedSendTime,
  sendWindowForMerchant,
  getSupabaseServiceClient,
  MAX_SEND_BACKDATE_MS,
  STALE_SEND_CUTOFF_MS,
} from '@recete/shared';
import { scheduleMessage } from '../queues.js';
import { decryptPhone } from './encryption.js';
import type { ScheduledMessageJobData } from '@recete/shared';
import type { NormalizedEvent } from './events.js';

export interface ScheduleMessageOptions {
  userId: string;
  orderId?: string;
  merchantId: string;
  messageType: 'welcome' | 'checkin_t3' | 'checkin_t14' | 'upsell';
  scheduledFor: Date;
  messageTemplate?: string;
  /** Welcome: the order's products, for the usage guide. */
  productIds?: string[];
  productNames?: string[];
  /** The merchant's own test message: goes out now, outside the send window too. */
  isTest?: boolean;
}

/**
 * The task row is stored but its queue job could not be added. Not lost: the
 * workers' reconciler (sweepers.ts) adds the job once Redis is back.
 */
export class MessageEnqueueError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'MessageEnqueueError';
  }
}

/**
 * The BullMQ job id of a scheduled message. Stable, so webhook replays and the
 * reconciler (requeueScheduledTask) can't create a second job for the same
 * message.
 */
export function scheduledTaskJobId(input: {
  messageType: string;
  orderId?: string | null;
  userId: string;
  executeAt: Date;
}): string {
  return input.orderId
    ? `${input.messageType}-${input.orderId}`
    : `${input.messageType}-${input.userId}-${input.executeAt.getTime()}`;
}

/**
 * Schedule a message for a user
 */
export async function scheduleUserMessage(
  options: ScheduleMessageOptions
): Promise<{ taskId: string; jobId: string }> {
  const serviceClient = getSupabaseServiceClient();

  // Idempotency: skip if a pending/completed task already exists for this order + type
  if (options.orderId) {
    const { data: existing } = await serviceClient
      .from('scheduled_tasks')
      .select('id')
      .eq('order_id', options.orderId)
      .eq('merchant_id', options.merchantId)
      .eq('task_type', options.messageType)
      .in('status', ['pending', 'completed'])
      .limit(1)
      .maybeSingle();

    if (existing) {
      return { taskId: existing.id, jobId: 'already_scheduled' };
    }
  }

  // Get user phone number (decrypt)
  const { data: user, error: userError } = await serviceClient
    .from('users')
    .select('id, phone')
    .eq('id', options.userId)
    .eq('merchant_id', options.merchantId)
    .single();

  if (userError || !user) {
    throw new Error('User not found');
  }

  // Decrypt phone
  const phoneNumber = decryptPhone(user.phone);

  // A check-in whose time is already more than a day gone (the delivery was
  // reported late, or backdated) is recorded as skipped: sending every missed
  // check-in at once is a burst of stale messages, not care.
  const now = new Date();
  if (now.getTime() - options.scheduledFor.getTime() > MAX_SEND_BACKDATE_MS) {
    const { data: skipped, error: skipError } = await serviceClient
      .from('scheduled_tasks')
      .insert({
        merchant_id: options.merchantId,
        user_id: options.userId,
        order_id: options.orderId || null,
        task_type: options.messageType,
        execute_at: options.scheduledFor.toISOString(),
        status: 'skipped',
        status_reason: 'backdated',
      })
      .select('id')
      .single();
    if (skipError || !skipped) {
      throw new Error(`Failed to record skipped task: ${skipError?.message}`);
    }
    return { taskId: skipped.id, jobId: 'skipped_backdated' };
  }

  // Automated messages wait for the daytime send window (sendWindow.ts).
  const executeAt = options.isTest
    ? options.scheduledFor
    : automatedSendTime(options.scheduledFor, now, await sendWindowForMerchant(options.merchantId));

  // Create scheduled task in database
  const { data: task, error: taskError } = await serviceClient
    .from('scheduled_tasks')
    .insert({
      merchant_id: options.merchantId,
      user_id: options.userId,
      order_id: options.orderId || null,
      task_type: options.messageType,
      execute_at: executeAt.toISOString(),
      status: 'pending',
    })
    .select('id')
    .single();

  if (taskError || !task) {
    throw new Error(`Failed to create scheduled task: ${taskError?.message}`);
  }

  const stableJobId = scheduledTaskJobId({
    messageType: options.messageType,
    orderId: options.orderId,
    userId: options.userId,
    executeAt,
  });

  // Add to BullMQ queue. The row is written first; if the queue is down, the
  // row is marked failed with status_reason 'enqueue_failed' instead of staying
  // 'pending' with no job behind it (which blocked rescheduling forever). The
  // workers' reconciler picks those rows up again once Redis is back.
  let job: { id?: string | null };
  try {
    job = await scheduleMessage({
      type: options.messageType,
      userId: options.userId,
      orderId: options.orderId,
      merchantId: options.merchantId,
      to: phoneNumber,
      message: options.messageTemplate || '',
      scheduledFor: executeAt.toISOString(),
      productIds: options.productIds?.length ? options.productIds : undefined,
      productNames: options.productNames?.length ? options.productNames : undefined,
      isTest: options.isTest || undefined,
    }, stableJobId);
  } catch (enqueueError) {
    await serviceClient
      .from('scheduled_tasks')
      .update({ status: 'failed', status_reason: 'enqueue_failed' })
      .eq('id', task.id);
    throw new MessageEnqueueError(enqueueError);
  }

  return {
    taskId: task.id,
    jobId: String(job.id),
  };
}

/**
 * Re-add the BullMQ job of a scheduled task whose job is missing (the enqueue
 * failed, or Redis lost it). Called by the workers' reconciler through
 * POST /api/events/scheduled-tasks/:id/requeue; the job id is the same stable
 * id, so a job that does exist is never duplicated.
 */
export async function requeueScheduledTask(
  taskId: string,
  merchantId: string
): Promise<{ requeued: boolean; reason?: string }> {
  const serviceClient = getSupabaseServiceClient();
  const { data: task, error } = await serviceClient
    .from('scheduled_tasks')
    .select('id, user_id, order_id, task_type, execute_at, status, status_reason, created_at')
    .eq('id', taskId)
    .eq('merchant_id', merchantId)
    .maybeSingle();
  if (error) throw new Error(`Failed to load scheduled task: ${error.message}`);
  if (!task) return { requeued: false, reason: 'not_found' };

  const revivable =
    task.status === 'pending' ||
    (task.status === 'failed' && task.status_reason === 'enqueue_failed');
  if (!revivable) return { requeued: false, reason: `status_${task.status}` };
  // Only order check-ins: a manual message's custom text is not stored.
  if (!task.order_id) return { requeued: false, reason: 'no_order' };

  // Another row for the same order and type already covers it.
  if (task.status === 'failed') {
    const { data: other } = await serviceClient
      .from('scheduled_tasks')
      .select('id')
      .eq('order_id', task.order_id)
      .eq('merchant_id', merchantId)
      .eq('task_type', task.task_type)
      .in('status', ['pending', 'completed'])
      .limit(1)
      .maybeSingle();
    if (other) return { requeued: false, reason: 'superseded' };
  }

  const executeAt = new Date(task.execute_at);
  if (Date.now() - executeAt.getTime() > STALE_SEND_CUTOFF_MS) {
    await serviceClient
      .from('scheduled_tasks')
      .update({ status: 'skipped', status_reason: 'stale' })
      .eq('id', task.id);
    return { requeued: false, reason: 'stale' };
  }

  const { data: user } = await serviceClient
    .from('users')
    .select('phone')
    .eq('id', task.user_id)
    .eq('merchant_id', merchantId)
    .maybeSingle();
  if (!user?.phone) return { requeued: false, reason: 'user_missing' };

  const welcome =
    task.task_type === 'welcome'
      ? await welcomeContentForOrder(serviceClient, task.order_id, merchantId)
      : {};

  await scheduleMessage(
    {
      ...welcome,
      type: task.task_type as ScheduledMessageJobData['type'],
      userId: task.user_id,
      orderId: task.order_id,
      merchantId,
      to: decryptPhone(user.phone),
      message: '',
      // Its original time: the worker defers it into the send window and
      // judges staleness from this.
      scheduledFor: executeAt.toISOString(),
      // Judge staleness from when it was first scheduled, not from now.
      originallyQueuedAt: task.created_at ?? undefined,
    },
    scheduledTaskJobId({
      messageType: task.task_type,
      orderId: task.order_id,
      userId: task.user_id,
      executeAt,
    })
  );
  if (task.status !== 'pending') {
    await serviceClient
      .from('scheduled_tasks')
      .update({ status: 'pending', status_reason: null })
      .eq('id', task.id);
  }
  return { requeued: true };
}

/** The products in an order event, as the welcome message needs them. */
export function welcomeProducts(items: NormalizedEvent['items']) {
  return {
    productIds: (items ?? []).map((i) => i.external_product_id).filter((id): id is string => Boolean(id)),
    productNames: (items ?? []).map((i) => (typeof i.name === 'string' ? i.name.trim() : '')).filter(Boolean),
  };
}

/**
 * What the lost welcome job carried. The task row has no products, so they come
 * from the order's stored event; without them the customer would get a greeting
 * instead of the guide.
 */
async function welcomeContentForOrder(
  serviceClient: ReturnType<typeof getSupabaseServiceClient>,
  orderId: string,
  merchantId: string
): Promise<Pick<ScheduledMessageJobData, 'productIds' | 'productNames' | 'isTest'>> {
  const { data: order, error: orderError } = await serviceClient
    .from('orders')
    .select('external_order_id')
    .eq('id', orderId)
    .eq('merchant_id', merchantId)
    .maybeSingle();
  if (orderError) throw new Error(`Failed to load the order: ${orderError.message}`);
  if (!order) return {};
  const { data: rows, error } = await serviceClient
    .from('external_events')
    .select('payload')
    .eq('merchant_id', merchantId)
    .contains('payload', { external_order_id: order.external_order_id })
    .order('received_at', { ascending: false })
    .limit(1);
  if (error) throw new Error(`Failed to load the order's event: ${error.message}`);
  const event = rows?.[0]?.payload as NormalizedEvent | undefined;
  if (!event) return {};
  return { ...welcomeProducts(event.items), isTest: event.source === 'test' || undefined };
}

/**
 * Schedule post-delivery messages for an order
 * T+3: Check-in message
 * T+14: Follow-up + upsell
 */
export async function scheduleOrderMessages(
  orderId: string,
  merchantId: string,
  deliveryDate: Date
): Promise<{ tasks: Array<{ taskId: string; jobId: string }>; failed: number }> {
  // Get order with user
  const serviceClient = getSupabaseServiceClient();

  const { data: order, error: orderError } = await serviceClient
    .from('orders')
    .select('id, user_id, delivery_date')
    .eq('id', orderId)
    .eq('merchant_id', merchantId)
    .single();

  if (orderError || !order) {
    throw new Error('Order not found');
  }

  const tasks: Array<{ taskId: string; jobId: string }> = [];
  // Not stored at all; a stored task without a job is the reconciler's to add.
  let failed = 0;

  // T+3: Check-in message (3 days after delivery)
  const checkinT3Date = new Date(deliveryDate);
  checkinT3Date.setDate(checkinT3Date.getDate() + 3);

  try {
    const t3Task = await scheduleUserMessage({
      userId: order.user_id,
      orderId: order.id,
      merchantId,
      messageType: 'checkin_t3',
      scheduledFor: checkinT3Date,
    });
    tasks.push(t3Task);
  } catch (error) {
    console.error('Failed to schedule T+3 message:', error);
    if (!(error instanceof MessageEnqueueError)) failed++;
  }

  // T+14: Follow-up + upsell (14 days after delivery)
  const checkinT14Date = new Date(deliveryDate);
  checkinT14Date.setDate(checkinT14Date.getDate() + 14);

  try {
    const t14Task = await scheduleUserMessage({
      userId: order.user_id,
      orderId: order.id,
      merchantId,
      messageType: 'checkin_t14',
      scheduledFor: checkinT14Date,
    });
    tasks.push(t14Task);
  } catch (error) {
    console.error('Failed to schedule T+14 message:', error);
    if (!(error instanceof MessageEnqueueError)) failed++;
  }

  return { tasks, failed };
}

/**
 * Cancel scheduled messages for an order
 */
export async function cancelOrderMessages(
  orderId: string,
  merchantId: string
): Promise<{ cancelled: number }> {
  const serviceClient = getSupabaseServiceClient();

  // Update scheduled tasks to cancelled
  const { data, error } = await serviceClient
    .from('scheduled_tasks')
    .update({ status: 'cancelled' })
    .eq('order_id', orderId)
    .eq('merchant_id', merchantId)
    .eq('status', 'pending')
    .select('id');

  if (error) {
    throw new Error(`Failed to cancel messages: ${error.message}`);
  }

  // Queued jobs stay in BullMQ; the worker skips them because the task is
  // cancelled or the order is cancelled/returned (orderMessageSkipReason).

  return { cancelled: data?.length || 0 };
}

/**
 * Get scheduled messages for a user
 */
export async function getUserScheduledMessages(
  userId: string,
  merchantId: string
): Promise<any[]> {
  const serviceClient = getSupabaseServiceClient();

  const { data: tasks, error } = await serviceClient
    .from('scheduled_tasks')
    .select('*')
    .eq('user_id', userId)
    .eq('merchant_id', merchantId)
    .eq('status', 'pending')
    .order('execute_at', { ascending: true });

  if (error) {
    throw new Error(`Failed to get scheduled messages: ${error.message}`);
  }

  return tasks || [];
}
