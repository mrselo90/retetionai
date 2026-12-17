/**
 * Merchant funnel: the first time each step happened for a store
 * (public.merchant_funnel_events, migration 056). The API and the workers
 * record steps where they happen; GET /api/admin/funnel reads them.
 *
 * Idempotent: one row per (merchant, event), and a repeat is ignored, so the
 * first timestamp is kept. Recording never throws and never blocks the caller's
 * own work: a funnel row is not worth failing an install or a message for.
 */
import { getSupabaseServiceClient } from './supabase.js';
import { logger } from './logger.js';

/** In funnel order. Keep in sync with the CHECK constraint in migration 056. */
export const FUNNEL_EVENTS = [
  'app_installed',
  'preview_viewed',
  'preview_question_asked',
  'plan_approved',
  'whatsapp_linked',
  'test_message_sent',
  'first_customer_message_sent',
] as const;

export type FunnelEvent = (typeof FUNNEL_EVENTS)[number];

export function isFunnelEvent(value: unknown): value is FunnelEvent {
  return typeof value === 'string' && (FUNNEL_EVENTS as readonly string[]).includes(value);
}

type FunnelClient = Pick<ReturnType<typeof getSupabaseServiceClient>, 'from'>;

export interface RecordFunnelEventOptions {
  metadata?: Record<string, unknown>;
  occurredAt?: Date;
  /** For tests and callers holding their own service client. */
  client?: FunnelClient;
}

/** Postgres "relation does not exist": migration 056 not applied yet. */
function isMissingTable(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '42P01';
}

/**
 * Records `event` for the merchant unless it was recorded before. True when the
 * write went through (new or already there), false when it failed.
 */
export async function recordFunnelEvent(
  merchantId: string | null | undefined,
  event: FunnelEvent,
  options: RecordFunnelEventOptions = {}
): Promise<boolean> {
  if (!merchantId || !isFunnelEvent(event)) return false;
  try {
    const client = options.client ?? getSupabaseServiceClient();
    const { error } = await client.from('merchant_funnel_events').upsert(
      {
        merchant_id: merchantId,
        event,
        occurred_at: (options.occurredAt ?? new Date()).toISOString(),
        metadata: options.metadata ?? {},
      },
      { onConflict: 'merchant_id,event', ignoreDuplicates: true }
    );
    if (error) {
      if (!isMissingTable(error)) {
        logger.warn({ error, merchantId, event }, 'Funnel event not recorded');
      }
      return false;
    }
    return true;
  } catch (error) {
    logger.warn({ error, merchantId, event }, 'Funnel event not recorded');
    return false;
  }
}
