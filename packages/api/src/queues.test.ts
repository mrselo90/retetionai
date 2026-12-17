import { beforeEach, describe, expect, it, vi } from 'vitest';

const add = vi.hoisted(() => vi.fn(async () => ({ id: 'job-1' })));

vi.mock('bullmq', () => ({
  Queue: class {
    add = add;
  },
}));

import {
  QueueAddTimeoutError,
  SCHEDULED_MESSAGE_JOB_OPTIONS,
  addWhatsAppInboundJob,
  scheduleMessage,
  withQueueTimeout,
} from './queues.js';

describe('scheduleMessage', () => {
  beforeEach(() => add.mockClear());

  it('retries with backoff and does not keep job data in Redis forever', async () => {
    await scheduleMessage(
      {
        type: 'welcome',
        userId: 'u1',
        orderId: 'o1',
        merchantId: 'm1',
        to: '+905551112233',
        scheduledFor: new Date(Date.now() + 60_000).toISOString(),
      } as never,
      'stable-1'
    );

    expect(add).toHaveBeenCalledTimes(1);
    const opts = (add.mock.calls[0] as unknown[])[2] as Record<string, unknown>;
    expect(opts.jobId).toBe('stable-1');
    expect(opts.attempts).toBeGreaterThan(1);
    expect(opts.backoff).toEqual({ type: 'exponential', delay: expect.any(Number) });
    expect(opts.removeOnComplete).toEqual(SCHEDULED_MESSAGE_JOB_OPTIONS.removeOnComplete);
    expect(opts.removeOnFail).toEqual(SCHEDULED_MESSAGE_JOB_OPTIONS.removeOnFail);
    expect(opts.delay as number).toBeGreaterThan(0);
  });

  it('omits jobId when no stable id is given', async () => {
    await scheduleMessage({
      type: 'welcome',
      userId: 'u1',
      merchantId: 'm1',
      to: '+905551112233',
      scheduledFor: new Date(0).toISOString(),
    } as never);

    const opts = (add.mock.calls[0] as unknown[])[2] as Record<string, unknown>;
    expect(opts.jobId).toBeUndefined();
    expect(opts.delay).toBe(0);
    expect(opts.attempts).toBe(SCHEDULED_MESSAGE_JOB_OPTIONS.attempts);
  });
});

describe('withQueueTimeout', () => {
  it('returns the job when Redis answers in time', async () => {
    await expect(withQueueTimeout('q', Promise.resolve({ id: '1' }), 50)).resolves.toEqual({ id: '1' });
  });

  it('fails fast instead of hanging while Redis is down', async () => {
    const hanging = new Promise<never>(() => undefined);
    const started = Date.now();
    await expect(withQueueTimeout('scheduled-messages', hanging, 30)).rejects.toBeInstanceOf(QueueAddTimeoutError);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('passes a Redis error through', async () => {
    await expect(withQueueTimeout('q', Promise.reject(new Error('READONLY')), 50)).rejects.toThrow('READONLY');
  });
});

describe('addWhatsAppInboundJob', () => {
  beforeEach(() => add.mockClear());

  it('retries a customer message with backoff instead of trying once', async () => {
    await addWhatsAppInboundJob({ inboundEventId: 'in-1', merchantId: 'm1' });
    const opts = (add.mock.calls[0] as unknown[])[2] as Record<string, unknown>;
    expect(opts.jobId).toBe('in-1');
    expect(opts.attempts).toBe(4);
    expect(opts.backoff).toEqual({ type: 'exponential', delay: expect.any(Number) });
  });
});
