import { getSupabaseServiceClient } from '@recete/shared';
import { decryptPhone } from './encryption.js';
import { fetchAllRows } from './fetchAllRows.js';

// Credentials, not data about anyone: they must not travel in a file that gets
// mailed around.
const MERCHANT_SECRETS = ['api_keys', 'webhook_secret'];
const INTEGRATION_SECRETS = ['auth_data'];

function without(row: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));
}

/**
 * Export all merchant data. Throws rather than hand over a file with parts
 * missing: a failed query used to export as an empty list.
 */
export async function exportMerchantData(merchantId: string): Promise<{
  merchant: any;
  integrations: any[];
  products: any[];
  users: any[];
  orders: any[];
  conversations: any[];
  analytics_events: any[];
  exported_at: string;
}> {
  const supabase = getSupabaseServiceClient();

  const { data: merchant, error: merchantError } = await supabase
    .from('merchants')
    .select('*')
    .eq('id', merchantId)
    .maybeSingle();
  if (merchantError) throw new Error(`Failed to export merchant: ${merchantError.message}`);

  const all = (table: string, columns = '*') =>
    fetchAllRows<any>((from, to) =>
      supabase.from(table).select(columns).eq('merchant_id', merchantId).order('id').range(from, to) as any
    );

  // Analytics events: last 2 years
  const twoYearsAgo = new Date();
  twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);

  const [integrations, products, users, orders, conversations, analytics_events] = await Promise.all([
    all('integrations'),
    all('products'),
    // Without phone numbers: exported as masked
    all('users', 'id, merchant_id, name, consent_status, created_at, updated_at'),
    all('orders'),
    all('conversations'),
    fetchAllRows<any>((from, to) =>
      supabase
        .from('analytics_events')
        .select('*')
        .eq('merchant_id', merchantId)
        .gte('created_at', twoYearsAgo.toISOString())
        .order('id')
        .range(from, to)
    ),
  ]);

  return {
    merchant: merchant ? without(merchant, MERCHANT_SECRETS) : null,
    integrations: integrations.map((row) => without(row, INTEGRATION_SECRETS)),
    products,
    users: users.map((u) => ({
      ...u,
      phone: '[REDACTED - Encrypted]', // Don't export encrypted phone numbers
    })),
    orders,
    conversations,
    analytics_events,
    exported_at: new Date().toISOString(),
  };
}

/**
 * Export user data (for end users)
 */
export async function exportUserData(userId: string): Promise<{
  user: any;
  orders: any[];
  conversations: any[];
  exported_at: string;
}> {
  const supabase = getSupabaseServiceClient();

  // The person's own data: their real phone and e-mail, not placeholders.
  const { data: user } = await supabase
    .from('users')
    .select('id, merchant_id, name, phone, email, shopify_customer_id, consent_status, created_at, updated_at')
    .eq('id', userId)
    .single();

  if (!user) {
    throw new Error('User not found');
  }

  let phone: string | null = null;
  try {
    phone = user.phone ? decryptPhone(user.phone) : null;
  } catch {
    phone = null;
  }

  // Export user's orders
  const { data: orders, error: ordersError } = await supabase
    .from('orders')
    .select('*')
    .eq('user_id', userId);

  // Export user's conversations
  const { data: conversations, error: conversationsError } = await supabase
    .from('conversations')
    .select('*')
    .eq('user_id', userId);

  if (ordersError || conversationsError) {
    throw new Error(`Failed to export user data: ${(ordersError || conversationsError)!.message}`);
  }

  return {
    user: {
      ...user,
      phone,
    },
    orders: orders || [],
    conversations: conversations || [],
    exported_at: new Date().toISOString(),
  };
}
