/**
 * Redis connection setup
 * Provides configured Redis client for BullMQ queues
 */

import { Redis } from 'ioredis';
import { logger } from './logger.js';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

let redisClient: Redis | null = null;

/**
 * Get Redis client instance (singleton) for BullMQ queues and workers.
 * Creates connection on first call, reuses on subsequent calls.
 * For plain commands use getRedisCommandClient(), which fails fast.
 */
export function getRedisClient(): Redis {
  if (!redisClient) {
    redisClient = new Redis(redisUrl, {
      // ioredis 6 speaks RESP3 by default, which changes the reply shapes of
      // some commands. BullMQ and our own calls share this client, so keep the
      // RESP2 wire protocol they were written against.
      protocol: 2,
      maxRetriesPerRequest: null, // Required for BullMQ
      enableReadyCheck: true,
      retryStrategy: (times: number) => {
        if (times > 10) {
          // After 10 retries, log error and continue trying
          logger.error({ times }, 'Redis connection retry attempt');
        }
        const delay = Math.min(times * 100, 3000); // Exponential backoff up to 3 seconds
        return delay;
      },
      reconnectOnError: (err: Error) => {
        // Reconnect on specific errors
        const reconnectErrors = ['READONLY', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND'];
        const shouldReconnect = reconnectErrors.some(errType => 
          err.message.includes(errType)
        );
        if (shouldReconnect) {
          logger.info({ message: err.message }, 'Redis reconnecting');
          return true;
        }
        return false;
      },
      lazyConnect: false, // Connect immediately
      enableOfflineQueue: true, // Queue commands while offline
      connectTimeout: 10000, // 10 seconds
      keepAlive: 30000, // Keep connection alive with 30s intervals
    });

    redisClient.on('error', (err: Error) => {
      logger.error({ message: err.message }, 'Redis connection error');
      // Don't crash the app on Redis errors
    });

    redisClient.on('connect', () => {
      logger.info('Redis connected');
    });

    redisClient.on('ready', () => {
      logger.info('Redis ready');
    });

    redisClient.on('reconnecting', () => {
      logger.info('Redis reconnecting...');
    });

    redisClient.on('close', () => {
      logger.info('Redis connection closed');
    });
  }

  return redisClient;
}

let commandClient: Redis | null = null;

/**
 * Fail-fast Redis client for plain commands (rate limiting, cache, locks,
 * health checks). The BullMQ client above queues commands and retries them
 * forever while Redis is down, which would make callers hang instead of
 * reaching their fallback. This one rejects at once when disconnected and
 * gives up on a slow command after a short timeout.
 * Never pass it to BullMQ: BullMQ requires maxRetriesPerRequest: null.
 */
export function getRedisCommandClient(): Redis {
  if (!commandClient) {
    commandClient = new Redis(redisUrl, {
      protocol: 2,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false, // Reject while disconnected instead of queueing
      enableReadyCheck: true,
      connectTimeout: 5000,
      commandTimeout: 2000,
      keepAlive: 30000,
      retryStrategy: (times: number) => Math.min(times * 200, 3000),
    });

    commandClient.on('error', (err: Error) => {
      logger.error({ message: err.message }, 'Redis command client error');
    });
  }

  return commandClient;
}

/**
 * Close Redis connection
 * Useful for graceful shutdown
 */
export async function closeRedisConnection(): Promise<void> {
  if (redisClient) {
    await redisClient.quit();
    redisClient = null;
  }
  if (commandClient) {
    // quit() would wait on a dead connection; disconnect() doesn't.
    commandClient.disconnect();
    commandClient = null;
  }
}

/**
 * Health check for Redis connection
 */
/**
 * Waits (up to timeoutMs) for the command client's first connection. It has
 * no offline queue, so a command sent while it is still connecting fails at
 * once: right after a restart /health answered 503 and the deploy rolled back.
 */
export async function waitForRedisCommandClient(timeoutMs = 1000): Promise<Redis> {
  const client = getRedisCommandClient();
  if (client.status === 'ready') return client;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, timeoutMs);
    function done() {
      clearTimeout(timer);
      client.off('ready', done);
      resolve();
    }
    client.once('ready', done);
  });
  return client;
}

export async function checkRedisHealth(): Promise<boolean> {
  try {
    const redis = await waitForRedisCommandClient();
    const result = await redis.ping();
    return result === 'PONG';
  } catch (error) {
    logger.error({ err: error }, 'Redis health check failed');
    return false;
  }
}

