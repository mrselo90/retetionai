/**
 * Erasing one store customer (an end user): every row that holds their phone,
 * email or Shopify id, not only the rows keyed by user_id.
 *
 * Used by Shopify customers/redact and by the merchant-initiated user deletion
 * (DELETE /api/gdpr/users/:userId/delete).
 */

import { getSupabaseServiceClient, logger } from '@recete/shared';
import { decryptPhone } from './encryption.js';
import { normalizePhone } from './events.js';

type SupabaseClient = ReturnType<typeof getSupabaseServiceClient>;
type StepResult = { error: { message: string; code?: string } | null };

/** PostgREST / Postgres codes for "this table does not exist". */
const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);

export function isMissingTableError(error: { code?: string } | null | undefined): boolean {
  return Boolean(error?.code && MISSING_TABLE_CODES.has(error.code));
}

export type CustomerIdentifiers = {
  phones: string[];
  emails: string[];
  customerIds: string[];
};

/**
 * The forms one number may be stored in: E.164 (what normalizePhone and the
 * order pipeline write) and bare digits (what some WhatsApp payloads carry).
 */
export function phoneVariants(phone: string): string[] {
  const out = new Set<string>();
  const raw = (phone || '').trim();
  if (!raw) return [];
  let normalized: string | null = null;
  try {
    normalized = normalizePhone(raw);
  } catch {
    normalized = null;
  }
  for (const value of [raw, normalized]) {
    if (!value) continue;
    out.add(value);
    const digits = value.replace(/\D/g, '');
    if (digits.length >= 8) {
      out.add(digits);
      out.add(`+${digits}`);
    }
  }
  return [...out];
}

/**
 * Reads the matched users' stored phone (decrypted), email and Shopify id, so
 * rows keyed by those, not by user_id, can be found too.
 */
export async function collectCustomerIdentifiers(
  supabase: SupabaseClient,
  merchantId: string,
  userIds: string[]
): Promise<CustomerIdentifiers> {
  const phones = new Set<string>();
  const emails = new Set<string>();
  const customerIds = new Set<string>();
  if (userIds.length === 0) return { phones: [], emails: [], customerIds: [] };

  const { data, error } = await supabase
    .from('users')
    .select('id, phone, email, shopify_customer_id')
    .eq('merchant_id', merchantId)
    .in('id', userIds);
  if (error) {
    throw new Error(`[GDPR] Failed loading customer identifiers: ${error.message}`);
  }

  for (const row of (data || []) as Array<{
    id: string;
    phone?: string | null;
    email?: string | null;
    shopify_customer_id?: string | null;
  }>) {
    if (typeof row.phone === 'string' && row.phone) {
      try {
        phones.add(decryptPhone(row.phone));
      } catch {
        // Legacy rows may hold a plain number; an undecryptable one is skipped
        // (its user_id-keyed rows are still deleted).
        if (!row.phone.includes(':')) phones.add(row.phone);
        else logger.warn({ userId: row.id }, '[GDPR] Stored phone could not be decrypted');
      }
    }
    if (typeof row.email === 'string' && row.email.trim()) emails.add(row.email.trim());
    if (row.shopify_customer_id) customerIds.add(String(row.shopify_customer_id));
  }

  return { phones: [...phones], emails: [...emails], customerIds: [...customerIds] };
}

export function mergeIdentifiers(...sets: Array<Partial<CustomerIdentifiers>>): CustomerIdentifiers {
  const phones = new Set<string>();
  const emails = new Set<string>();
  const customerIds = new Set<string>();
  for (const set of sets) {
    for (const p of set.phones || []) for (const v of phoneVariants(p)) phones.add(v);
    for (const e of set.emails || []) {
      const trimmed = e.trim();
      if (!trimmed) continue;
      emails.add(trimmed);
      emails.add(trimmed.toLowerCase());
    }
    for (const id of set.customerIds || []) if (id) customerIds.add(String(id));
  }
  return { phones: [...phones], emails: [...emails], customerIds: [...customerIds] };
}

/** Throws when a step fails (a missing table means there is nothing to delete). */
function mustSucceed(step: string, result: StepResult) {
  if (result.error && !isMissingTableError(result.error)) {
    throw new Error(`[GDPR] Redact step "${step}" failed: ${result.error.message}`);
  }
}

/**
 * Deletes everything held about the given users of one merchant, children
 * before parents. `identifiers` should already hold every phone variant
 * (see mergeIdentifiers). The users row goes last, so a failure part way
 * leaves the user in place and a retry finds them again.
 */
export async function eraseCustomerRecords(
  supabase: SupabaseClient,
  merchantId: string,
  userIds: string[],
  identifiers: CustomerIdentifiers
): Promise<void> {
  const { phones, emails, customerIds } = identifiers;

  if (phones.length > 0) {
    mustSucceed(
      'whatsapp_inbound_events',
      await supabase
        .from('whatsapp_inbound_events')
        .delete()
        .eq('merchant_id', merchantId)
        .in('from_phone', phones)
    );
    mustSucceed(
      'whatsapp_outbound_events by phone',
      await supabase
        .from('whatsapp_outbound_events')
        .delete()
        .eq('merchant_id', merchantId)
        .in('to_phone', phones)
    );
  }

  if (userIds.length > 0) {
    mustSucceed(
      'whatsapp_outbound_events',
      await supabase
        .from('whatsapp_outbound_events')
        .delete()
        .eq('merchant_id', merchantId)
        .in('user_id', userIds)
    );
  }

  // Data-request exports without a user row (user_id null) name them in the payload.
  for (const customer of [
    ...customerIds.map((shopify_customer_id) => ({ shopify_customer_id })),
    ...emails.map((email) => ({ email })),
  ]) {
    mustSucceed(
      'gdpr_exports by customer',
      await supabase.from('gdpr_exports').delete().eq('merchant_id', merchantId).contains('payload', { customer })
    );
  }

  for (const customerId of customerIds) {
    mustSucceed(
      'external_events by customer id',
      await supabase
        .from('external_events')
        .delete()
        .eq('merchant_id', merchantId)
        .contains('payload', { customer: { shopify_customer_id: customerId } })
    );
  }
  for (const email of emails) {
    mustSucceed(
      'external_events by email',
      await supabase
        .from('external_events')
        .delete()
        .eq('merchant_id', merchantId)
        .contains('payload', { customer: { email } })
    );
  }
  for (const phone of phones) {
    mustSucceed(
      'external_events by phone',
      await supabase
        .from('external_events')
        .delete()
        .eq('merchant_id', merchantId)
        .contains('payload', { customer: { phone } })
    );
  }

  if (userIds.length === 0) return;

  // Rows whose foreign keys to conversations/orders/users do not cascade
  // (migration 009, 011): they would block the deletes below.
  for (const table of ['return_prevention_attempts', 'feedback_requests', 'abandoned_carts']) {
    mustSucceed(
      table,
      await supabase.from(table).delete().eq('merchant_id', merchantId).in('user_id', userIds)
    );
  }

  mustSucceed(
    'conversations',
    await supabase.from('conversations').delete().eq('merchant_id', merchantId).in('user_id', userIds)
  );
  // Conversations written before migration 025 have no merchant_id.
  mustSucceed(
    'conversations without merchant',
    await supabase.from('conversations').delete().is('merchant_id', null).in('user_id', userIds)
  );

  // Exports hold a copy of the customer's data, and their user_id is only
  // set to null when the user row goes (migration 028), so they would outlive it.
  mustSucceed(
    'gdpr_exports',
    await supabase.from('gdpr_exports').delete().eq('merchant_id', merchantId).in('user_id', userIds)
  );

  // Orders, scheduled tasks and delivery-template events cascade with the user.
  mustSucceed(
    'users',
    await supabase.from('users').delete().eq('merchant_id', merchantId).in('id', userIds)
  );
}
