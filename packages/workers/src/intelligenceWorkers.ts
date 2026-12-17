/**
 * Intelligence Workers
 * RFM Analysis, Churn Prediction, Product Recommendations (cron jobs).
 *
 * The abandoned-cart and feedback-request workers were removed (2026-12-17):
 * nothing produced their jobs, and both would have messaged the customer's
 * ENCRYPTED phone column with no consent or quiet-hours gate. Rebuild them on
 * the scheduled-messages path if those features come back.
 *
 * Every query pages with .range() (PostgREST caps a response at 1000 rows, so a
 * bigger store was silently cut off) and a Supabase error fails the job
 * instead of being read as "no rows".
 */

import { Worker } from 'bullmq';
import { getRedisClient, getSupabaseServiceClient, logger, QUEUE_NAMES } from '@recete/shared';

const connection = getRedisClient();

const PAGE_SIZE = 1000;

type QueryResult<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/** Read every row of a query, a page at a time. `page` must order by a unique key. */
async function fetchAll<T>(label: string, page: (from: number, to: number) => QueryResult<T>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`${label}: ${error.message}`);
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}

async function targetMerchantIds(merchantId: string | undefined): Promise<string[]> {
  if (merchantId) return [merchantId];
  const supabase = getSupabaseServiceClient();
  const merchants = await fetchAll<{ id: string }>('list merchants', (from, to) =>
    supabase.from('merchants').select('id').order('id').range(from, to)
  );
  return merchants.map((m) => m.id);
}

function throwOnError(label: string, result: { error: { message: string } | null }) {
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
}

// ────────────────────────────────────────────────────────
// 1. RFM Analysis Worker (daily cron)
// ────────────────────────────────────────────────────────
export const rfmWorker = new Worker(
  QUEUE_NAMES.RFM_ANALYSIS,
  async (job) => {
    const { merchantId } = job.data as { merchantId?: string };
    logger.info({ merchantId }, '[RFM] Starting analysis');
    const supabase = getSupabaseServiceClient();

    for (const mId of await targetMerchantIds(merchantId)) {
      const users = await fetchAll<{ id: string }>('RFM users', (from, to) =>
        supabase.from('users').select('id').eq('merchant_id', mId).order('id').range(from, to)
      );
      if (users.length === 0) continue;

      // All of the merchant's orders at once, grouped by customer (was one
      // query per customer).
      const orders = await fetchAll<{ id: string; user_id: string; created_at: string }>('RFM orders', (from, to) =>
        supabase
          .from('orders')
          .select('id, user_id, created_at')
          .eq('merchant_id', mId)
          .order('id')
          .range(from, to)
      );
      const byUser = new Map<string, { count: number; last: number }>();
      for (const o of orders) {
        const t = new Date(o.created_at).getTime();
        const entry = byUser.get(o.user_id) ?? { count: 0, last: 0 };
        entry.count++;
        if (t > entry.last) entry.last = t;
        byUser.set(o.user_id, entry);
      }

      const now = Date.now();
      for (const user of users) {
        const stats = byUser.get(user.id);
        const orderCount = stats?.count ?? 0;

        // Recency: days since last order
        const recencyDays = stats?.last ? Math.floor((now - stats.last) / (1000 * 60 * 60 * 24)) : 999;

        // Frequency: total order count
        const frequency = orderCount;

        // Monetary: use order count as proxy (no price column)
        const monetary = orderCount;

        // Score 1-5 for each dimension
        const recencyScore = recencyDays <= 7 ? 5 : recencyDays <= 30 ? 4 : recencyDays <= 90 ? 3 : recencyDays <= 180 ? 2 : 1;
        const frequencyScore = frequency >= 10 ? 5 : frequency >= 5 ? 4 : frequency >= 3 ? 3 : frequency >= 2 ? 2 : 1;
        const monetaryScore = monetary >= 10 ? 5 : monetary >= 5 ? 4 : monetary >= 3 ? 3 : monetary >= 2 ? 2 : 1;

        // Determine segment
        const total = recencyScore + frequencyScore + monetaryScore;
        let segment: string;
        if (total >= 13) segment = 'champions';
        else if (total >= 10) segment = 'loyal';
        else if (total >= 7) segment = 'promising';
        else if (total >= 4 && recencyScore <= 2) segment = 'at_risk';
        else if (total <= 3) segment = 'lost';
        else segment = 'new';

        throwOnError(
          'RFM update',
          await supabase
            .from('users')
            .update({
              rfm_score: { recency: recencyScore, frequency: frequencyScore, monetary: monetaryScore },
              segment,
            })
            .eq('id', user.id)
        );
      }

      logger.info({ merchantId: mId, usersProcessed: users.length }, '[RFM] Merchant analysis complete');
    }

    return { success: true };
  },
  { connection, concurrency: 1 }
);

// ────────────────────────────────────────────────────────
// 2. Churn Prediction Worker (weekly cron)
// ────────────────────────────────────────────────────────
export const churnWorker = new Worker(
  QUEUE_NAMES.CHURN_PREDICTION,
  async (job) => {
    const { merchantId } = job.data as { merchantId?: string };
    logger.info({ merchantId }, '[Churn] Starting prediction');
    const supabase = getSupabaseServiceClient();
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    for (const mId of await targetMerchantIds(merchantId)) {
      const users = await fetchAll<{ id: string; rfm_score: unknown }>('Churn users', (from, to) =>
        supabase.from('users').select('id, rfm_score').eq('merchant_id', mId).order('id').range(from, to)
      );
      if (users.length === 0) continue;

      for (const user of users) {
        const rfm = (user.rfm_score as { recency?: number; frequency?: number } | null) || {
          recency: 1,
          frequency: 1,
        };

        // Get recent conversation activity
        const recent = await supabase
          .from('conversations')
          .select('*', { count: 'exact', head: true })
          .eq('user_id', user.id)
          .gte('updated_at', since);
        throwOnError('Churn conversations', recent);
        const recentConvs = recent.count ?? 0;

        // Simple logistic-style churn scoring
        // Low recency + low frequency + no recent conversations = high churn
        const recencyWeight = (5 - (rfm.recency || 1)) * 0.4; // Higher when recency is bad
        const frequencyWeight = (5 - (rfm.frequency || 1)) * 0.3;
        const engagementWeight = recentConvs > 0 ? 0 : 0.3;

        const churnProbability = Math.min(Math.max(recencyWeight + frequencyWeight + engagementWeight, 0), 1);

        throwOnError(
          'Churn update',
          await supabase
            .from('users')
            .update({
              churn_probability: Math.round(churnProbability * 10000) / 10000,
              churn_scored_at: new Date().toISOString(),
            })
            .eq('id', user.id)
        );
      }

      logger.info({ merchantId: mId }, '[Churn] Prediction complete');
    }

    return { success: true };
  },
  { connection, concurrency: 1 }
);

// ────────────────────────────────────────────────────────
// 3. Product Recommendations Worker (weekly cron)
// ────────────────────────────────────────────────────────
const UPSERT_CHUNK = 500;

export const recommendationsWorker = new Worker(
  QUEUE_NAMES.PRODUCT_RECOMMENDATIONS,
  async (job) => {
    const { merchantId } = job.data as { merchantId?: string };
    logger.info({ merchantId }, '[Recommendations] Starting calculation');
    const supabase = getSupabaseServiceClient();

    for (const mId of await targetMerchantIds(merchantId)) {
      const { count: orderCount, error: orderCountError } = await supabase
        .from('orders')
        .select('id', { count: 'exact', head: true })
        .eq('merchant_id', mId);
      if (orderCountError) throw new Error(`Recommendations orders: ${orderCountError.message}`);
      if ((orderCount ?? 0) < 2) continue;

      const products = await fetchAll<{ id: string }>('Recommendations products', (from, to) =>
        supabase.from('products').select('id').eq('merchant_id', mId).order('id').range(from, to)
      );
      if (products.length < 2) continue;

      // Simple co-occurrence: for now every product recommends the others
      // with an equal score.
      const productIds = products.map((p) => p.id);
      const runStartedAt = new Date().toISOString();
      const rows: Array<Record<string, unknown>> = [];
      for (let i = 0; i < productIds.length; i++) {
        for (let j = 0; j < productIds.length; j++) {
          if (i === j) continue;
          rows.push({
            merchant_id: mId,
            product_id: productIds[i],
            recommended_product_id: productIds[j],
            score: 1.0 / productIds.length,
            reason: 'co_purchase',
            updated_at: runStartedAt,
          });
        }
      }

      // Write the new set first, then drop only what it no longer contains.
      // Deleting first left the store with no recommendations at all when a
      // later insert failed.
      for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
        throwOnError(
          'Recommendations upsert',
          await supabase
            .from('product_recommendations')
            .upsert(rows.slice(i, i + UPSERT_CHUNK), { onConflict: 'merchant_id,product_id,recommended_product_id' })
        );
      }
      throwOnError(
        'Recommendations prune',
        await supabase.from('product_recommendations').delete().eq('merchant_id', mId).lt('updated_at', runStartedAt)
      );

      logger.info({ merchantId: mId, products: productIds.length }, '[Recommendations] Complete');
    }

    return { success: true };
  },
  { connection, concurrency: 1 }
);

// ────────────────────────────────────────────────────────
// Lifecycle
// ────────────────────────────────────────────────────────
export function getAllIntelligenceWorkers() {
  return [rfmWorker, churnWorker, recommendationsWorker];
}

export async function closeAllIntelligenceWorkers() {
  await Promise.all([rfmWorker.close(), churnWorker.close(), recommendationsWorker.close()]);
}

// Error/completion logging
for (const [name, worker] of Object.entries({
  RFM: rfmWorker,
  Churn: churnWorker,
  Recommendations: recommendationsWorker,
})) {
  worker.on('completed', (job) => logger.info({ jobId: job.id }, `[${name}] Job completed`));
  worker.on('failed', (job, err) => logger.error(err instanceof Error ? err : new Error(String(err)), `[${name}] Job ${job?.id} failed`));
}
