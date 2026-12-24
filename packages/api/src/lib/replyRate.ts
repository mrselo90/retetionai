import type { getSupabaseServiceClient } from '@recete/shared';

export interface ReplyStats {
  /** Conversations the store wrote first in. */
  contacted: number;
  /** Of those, the ones the customer wrote back in. */
  replied: number;
  /** Percentage, 0 when nobody was contacted: check `contacted` before showing it. */
  rate: number;
}

/**
 * How many customers wrote back after the store messaged them. A conversation
 * the customer started is left out: it is not a reply to anything. Counts only,
 * no history is loaded.
 */
export async function getReplyStats(
  serviceClient: ReturnType<typeof getSupabaseServiceClient>,
  merchantId: string
): Promise<ReplyStats> {
  const storeWroteFirst = () =>
    serviceClient
      .from('conversations')
      .select('id, users!inner(merchant_id)', { count: 'exact', head: true })
      .eq('users.merchant_id', merchantId)
      .in('history->0->>role', ['assistant', 'merchant']);

  const [contactedResult, repliedResult] = await Promise.all([
    storeWroteFirst(),
    storeWroteFirst().contains('history', JSON.stringify([{ role: 'user' }])),
  ]);

  const contacted = contactedResult.count || 0;
  const replied = repliedResult.count || 0;
  return {
    contacted,
    replied,
    rate: contacted > 0 ? Math.round((replied / contacted) * 100) : 0,
  };
}
