import './loadEnv.js';
import path from 'path';
import { fileURLToPath } from 'url';


import { Queue } from 'bullmq';
import { getAllWorkers, closeAllWorkers } from './workers.js';
import { closeAllQueues, setupDeadLetterForwarding } from './queues.js';
import { closeRedisConnection, logger, getRedisClient, QUEUE_NAMES } from '@recete/shared';
import { getAllIntelligenceWorkers, closeAllIntelligenceWorkers } from './intelligenceWorkers.js';
import { closeMaintenance, scheduleMaintenance } from './sweepers.js';

logger.info('Recete Workers starting...');

// Start all workers
const workers = getAllWorkers();
const intelligenceWorkers = getAllIntelligenceWorkers();
logger.info({ workerCount: workers.length + intelligenceWorkers.length }, 'Workers started');

setupDeadLetterForwarding();
logger.info('Dead-letter queue forwarding enabled');

// Schedule recurring intelligence jobs (cron-based)
const connection = getRedisClient();

const rfmQueue = new Queue(QUEUE_NAMES.RFM_ANALYSIS, { connection });
const churnQueue = new Queue(QUEUE_NAMES.CHURN_PREDICTION, { connection });
const recsQueue = new Queue(QUEUE_NAMES.PRODUCT_RECOMMENDATIONS, { connection });

// RFM: daily at 2 AM
rfmQueue.upsertJobScheduler('rfm-daily', { pattern: '0 2 * * *' }, { name: 'rfm-all', data: {} });
// Churn: weekly on Monday at 3 AM
churnQueue.upsertJobScheduler('churn-weekly', { pattern: '0 3 * * 1' }, { name: 'churn-all', data: {} });
// Recommendations: weekly on Tuesday at 4 AM
recsQueue.upsertJobScheduler('recs-weekly', { pattern: '0 4 * * 2' }, { name: 'recs-all', data: {} });

logger.info('Intelligence cron jobs scheduled (RFM daily, Churn weekly, Recommendations weekly)');

// Stuck inbound messages and scheduled messages without a job (sweepers.ts).
scheduleMaintenance()
  .then(() => logger.info('Maintenance sweep scheduled (every 10 minutes)'))
  .catch((err) => logger.error({ err }, 'Could not schedule the maintenance sweep'));

// Graceful shutdown. Worker.close() waits for running jobs, and an inbound job
// can take minutes (LLM + humanized send); the platform kills the process
// after its own grace period anyway, so stop waiting first and exit on our
// terms. Unfinished jobs are picked up again as stalled.
const SHUTDOWN_DEADLINE_MS = 25_000;
let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down gracefully...');
  const deadline = setTimeout(() => {
    logger.error({ deadlineMs: SHUTDOWN_DEADLINE_MS }, 'Shutdown deadline passed; exiting');
    process.exit(1);
  }, SHUTDOWN_DEADLINE_MS);
  deadline.unref();
  try {
    await closeAllWorkers();
    await closeAllIntelligenceWorkers();
    await closeMaintenance();
    await closeAllQueues();
    await Promise.all([rfmQueue.close(), churnQueue.close(), recsQueue.close()]);
    await closeRedisConnection();
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'Error during shutdown');
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
