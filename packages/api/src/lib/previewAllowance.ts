/**
 * What a merchant may try before picking a plan (migration 056).
 *
 * The AI routes need an approved plan (requirePaidSubscription), so a new
 * store saw nothing of what Recete writes for its own products. The preview
 * routes (routes/preview.ts) allow a few calls instead, for the store's
 * lifetime: a handful of product drafts and test questions, at most one
 * OpenAI call each. The counters live in merchant_preview_usage and are
 * spent through consume_preview_allowance, which grants at most what is left
 * under a row lock.
 */
import { getSupabaseServiceClient, logger } from '@recete/shared';

export const PREVIEW_LIMITS = {
  /** Products drafted in the preview, lifetime. */
  drafts: 3,
  /** Test questions answered in the preview, lifetime. */
  questions: 5,
} as const;

/** Test messages a store can send to its own linked number, per rolling 24 hours. */
export const OWNER_TEST_MESSAGES_PER_DAY = 3;

export type PreviewAllowanceKind = keyof typeof PREVIEW_LIMITS;

export const PREVIEW_LIMIT_MESSAGE = 'Pick a plan to keep going.';

export interface PreviewUsage {
  draftsUsed: number;
  draftsLimit: number;
  questionsUsed: number;
  questionsLimit: number;
  /** Shopify product ids drafted in the preview. */
  draftKeys: string[];
}

export function emptyPreviewUsage(): PreviewUsage {
  return {
    draftsUsed: 0,
    draftsLimit: PREVIEW_LIMITS.drafts,
    questionsUsed: 0,
    questionsLimit: PREVIEW_LIMITS.questions,
    draftKeys: [],
  };
}

export async function getPreviewUsage(merchantId: string): Promise<PreviewUsage> {
  const { data, error } = await getSupabaseServiceClient()
    .from('merchant_preview_usage')
    .select('drafts_used, questions_used, draft_keys')
    .eq('merchant_id', merchantId)
    .maybeSingle();
  if (error) throw new Error(`merchant_preview_usage lookup failed: ${error.message}`);
  const usage = emptyPreviewUsage();
  if (!data) return usage;
  return {
    ...usage,
    draftsUsed: Number(data.drafts_used) || 0,
    questionsUsed: Number(data.questions_used) || 0,
    draftKeys: Array.isArray(data.draft_keys) ? data.draft_keys.map(String) : [],
  };
}

/**
 * Spends up to `requested` units and answers how many were granted: fewer
 * when less is left, 0 when the preview is used up. Throws when the database
 * call fails, so the caller refuses rather than spends unmetered.
 */
export async function consumePreviewAllowance(
  merchantId: string,
  kind: PreviewAllowanceKind,
  requested: number
): Promise<number> {
  const wanted = Math.max(0, Math.floor(requested));
  if (wanted === 0) return 0;
  const { data, error } = await getSupabaseServiceClient().rpc('consume_preview_allowance', {
    p_merchant_id: merchantId,
    p_kind: kind,
    p_requested: wanted,
    p_limit: PREVIEW_LIMITS[kind],
  });
  if (error) throw new Error(`consume_preview_allowance failed: ${error.message}`);
  const granted = Number(data);
  return Number.isFinite(granted) ? Math.max(0, Math.min(wanted, granted)) : 0;
}

/** Gives back units for a call that failed. Best effort. */
export async function releasePreviewAllowance(
  merchantId: string,
  kind: PreviewAllowanceKind,
  amount: number
): Promise<void> {
  if (amount <= 0) return;
  const { error } = await getSupabaseServiceClient().rpc('release_preview_allowance', {
    p_merchant_id: merchantId,
    p_kind: kind,
    p_amount: amount,
  });
  if (error) logger.warn({ error, merchantId, kind, amount }, 'Preview allowance not released');
}

/** Remembers which Shopify products were drafted in the preview. Best effort. */
export async function addPreviewDraftKeys(merchantId: string, keys: string[]): Promise<void> {
  const clean = [...new Set(keys.map((key) => String(key).trim()).filter(Boolean))];
  if (clean.length === 0) return;
  const { error } = await getSupabaseServiceClient().rpc('add_preview_draft_keys', {
    p_merchant_id: merchantId,
    p_keys: clean,
  });
  if (error) logger.warn({ error, merchantId }, 'Preview draft keys not recorded');
}
