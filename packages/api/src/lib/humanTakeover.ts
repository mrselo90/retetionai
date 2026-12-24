import type { getSupabaseServiceClient } from '@recete/shared';

type ServiceClient = ReturnType<typeof getSupabaseServiceClient>;

/** A person's work on another thread of the same customer counts this long. */
export const OTHER_THREAD_TAKEOVER_MS = 3 * 24 * 60 * 60 * 1000;

export type HumanThread = {
  id: string;
  escalation_reason: string | null;
  updated_at: string | null;
};

/** The customer's threads a person is handling. Throws when it can't be read. */
export async function getHumanThreads(
  client: ServiceClient,
  input: { merchantId: string; userId: string }
): Promise<HumanThread[]> {
  const { data, error } = await client
    .from('conversations')
    .select('id, escalation_reason, updated_at')
    .eq('merchant_id', input.merchantId)
    .eq('user_id', input.userId)
    .eq('conversation_status', 'human');
  // Read as "nobody is", the assistant would talk over the merchant.
  if (error) throw new Error(`Failed to read who handles the conversation: ${error.message}`);
  return (data ?? []) as HumanThread[];
}

/**
 * Is a person handling this customer? In this thread, or recently in another
 * one: a thread belongs to an order, and the customer writes to one WhatsApp
 * chat, so a new order must not bring the assistant back mid-conversation.
 */
export function humanHandling(
  threads: HumanThread[],
  conversationId: string,
  now: Date = new Date()
): 'this_thread' | 'other_thread' | null {
  if (threads.some((t) => t.id === conversationId)) return 'this_thread';
  const since = now.getTime() - OTHER_THREAD_TAKEOVER_MS;
  return threads.some((t) => Date.parse(t.updated_at ?? '') >= since) ? 'other_thread' : null;
}

/**
 * Did the merchant step in while the answer was being written? Only a
 * merchant's own takeover: the assistant hands a thread over while it answers
 * (guardrails.ts escalateToHuman), and that answer must still go out.
 */
export function merchantTookOver(threads: HumanThread[], conversationId: string, now: Date = new Date()): boolean {
  return (
    humanHandling(
      threads.filter((t) => t.escalation_reason?.startsWith('merchant_')),
      conversationId,
      now
    ) !== null
  );
}
