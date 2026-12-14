import { afterAll, describe, expect, it, vi } from 'vitest';

// Nothing listens here, so this stands in for a Redis outage.
vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1');
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const redis = await import('./redis.js');

afterAll(async () => {
  await redis.closeRedisConnection();
  vi.unstubAllEnvs();
});

describe('Redis command client while Redis is down', () => {
  it('rejects at once instead of queueing the command', async () => {
    const started = Date.now();
    await expect(redis.getRedisCommandClient().get('k')).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('health check answers false promptly', async () => {
    const started = Date.now();
    await expect(redis.checkRedisHealth()).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('waits a bounded time for a first connection', async () => {
    const started = Date.now();
    await redis.waitForRedisCommandClient(300);
    expect(Date.now() - started).toBeLessThan(800);
  });

  it('is a different client from the BullMQ one', () => {
    const bull = redis.getRedisClient();
    expect(redis.getRedisCommandClient()).not.toBe(bull);
    expect(bull.options.maxRetriesPerRequest).toBeNull();
    bull.disconnect();
  });
});
