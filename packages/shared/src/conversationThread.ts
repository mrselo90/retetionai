import type { getSupabaseServiceClient } from './supabase.js';

type ServiceClient = ReturnType<typeof getSupabaseServiceClient>;

/**
 * The one conversation of a customer about an order (or about no order).
 *
 * The API and the workers each had their own version: the workers created rows
 * without merchant_id, and the API looked them up by merchant_id, so the guide
 * and the customer's reply to it ended up in two threads. Both also read any
 * lookup error, two rows included, as "no conversation" and made another one.
 *
 * Migration 057 makes (user_id, order_id) unique, so two messages arriving
 * together cannot create two threads either: the loser takes the winner's row.
 */
export async function getOrCreateConversationThread(
  client: ServiceClient,
  input: { userId: string; orderId?: string | null; merchantId: string }
): Promise<string> {
  const { userId, merchantId } = input;
  const orderId = input.orderId || null;

  const find = async (): Promise<string | null> => {
    const base = client.from('conversations').select('id, merchant_id').eq('user_id', userId);
    const { data, error } = await (orderId ? base.eq('order_id', orderId) : base.is('order_id', null))
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`Failed to look up conversation: ${error.message}`);
    if (!data) return null;

    const row = data as { id: string; merchant_id: string | null };
    if (row.merchant_id && row.merchant_id !== merchantId) {
      throw new Error('Conversation belongs to another merchant');
    }
    if (!row.merchant_id) {
      // A row from before the workers stored the merchant.
      const { error: ownerError } = await client
        .from('conversations')
        .update({ merchant_id: merchantId })
        .eq('id', row.id);
      if (ownerError) throw new Error(`Failed to update conversation: ${ownerError.message}`);
    }
    return row.id;
  };

  const existing = await find();
  if (existing) return existing;

  const { data: created, error } = await client
    .from('conversations')
    .insert({
      user_id: userId,
      order_id: orderId,
      merchant_id: merchantId,
      history: [],
      current_state: null,
    })
    .select('id')
    .single();
  if (!error && created?.id) return created.id as string;

  if (error?.code === '23505') {
    const winner = await find();
    if (winner) return winner;
  }
  throw new Error(`Failed to create conversation: ${error?.message ?? 'no row returned'}`);
}
