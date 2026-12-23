import { getSupabaseServiceClient, logger } from '@recete/shared';
import { permanentlyDeleteMerchantData } from './dataDeletion.js';
import { findShopifyIntegration } from './shopifyIntegrationLookup.js';
import { normalizeAndHashPhone } from './phoneLookup.js';
import { exportUserData } from './dataExport.js';
import { invalidateMerchantOverviewCache } from './cache.js';
import { notifyMerchantOfDataRequest } from './notifications.js';
import {
  collectCustomerIdentifiers,
  eraseCustomerRecords,
  mergeIdentifiers,
  type CustomerIdentifiers,
} from './customerErasure.js';

export type ShopifyGdprJobType = 'customers_data_request' | 'customers_redact' | 'shop_redact';

type ShopifyCustomerPayload = {
  id?: string | number | null;
  email?: string | null;
  phone?: string | null;
};

type ShopifyGdprPayload = {
  shop_domain?: string | null;
  customer?: ShopifyCustomerPayload | null;
};

async function resolveMerchantId(shopDomain?: string | null): Promise<string | null> {
  if (!shopDomain) return null;
  const supabase = getSupabaseServiceClient();
  // No activeOnly: shop/redact arrives 48h after uninstall, when the
  // integration is no longer active and still has to be found.
  const { integration, error } = await findShopifyIntegration(supabase, shopDomain);

  // Throw rather than return null. A null here reads as "we hold no data for
  // this shop", so the request was acknowledged and never acted on — a GDPR
  // deletion silently skipped. Throwing makes the webhook answer 500 and the job
  // retry, which is what an unanswered data request should do.
  if (error) {
    throw new Error(`Shopify integration lookup failed for GDPR request: ${error.message}`);
  }

  return integration?.merchant_id || null;
}

async function resolveUserIds(
  merchantId: string,
  customer?: ShopifyCustomerPayload | null
): Promise<{ userIds: string[]; normalizedPhone: string | null }> {
  const supabase = getSupabaseServiceClient();
  const customerId = customer?.id?.toString() || null;
  const customerEmail =
    typeof customer?.email === 'string' ? customer.email.trim().toLowerCase() : null;
  const customerPhone = typeof customer?.phone === 'string' ? customer.phone.trim() : null;

  const userFilters: Array<{
    field: 'shopify_customer_id' | 'email' | 'phone_lookup_hash';
    value: string;
  }> = [];

  if (customerId) userFilters.push({ field: 'shopify_customer_id', value: customerId });
  if (customerEmail) userFilters.push({ field: 'email', value: customerEmail });

  let normalizedPhone: string | null = null;
  if (customerPhone) {
    try {
      const phoneLookup = normalizeAndHashPhone(customerPhone);
      normalizedPhone = phoneLookup.normalizedPhone;
      userFilters.push({ field: 'phone_lookup_hash', value: phoneLookup.phoneLookupHash });
    } catch (phoneError) {
      logger.warn(
        { err: phoneError instanceof Error ? phoneError.message : 'invalid phone', merchantId },
        '[GDPR] Phone normalization failed while resolving user ids.'
      );
    }
  }

  let userIds: string[] = [];
  for (const filter of userFilters) {
    const { data: matchedUsers, error } = await supabase
      .from('users')
      .select('id')
      .eq('merchant_id', merchantId)
      .eq(filter.field, filter.value)
      .limit(50);

    // A failed lookup used to be skipped, so a redact could match nobody and
    // still complete. Failing the job keeps it from being marked done.
    if (error) {
      throw new Error(`[GDPR] Failed resolving users by ${filter.field}: ${error.message}`);
    }

    const ids = (matchedUsers || []).map((user: { id: string }) => user.id).filter(Boolean);
    userIds = [...new Set([...userIds, ...ids])];
  }

  return { userIds, normalizedPhone };
}

async function processCustomersDataRequest(
  jobId: string,
  merchantId: string,
  payload: ShopifyGdprPayload
) {
  const supabase = getSupabaseServiceClient();
  const shopDomain = payload.shop_domain || null;
  const customer = payload.customer || null;
  const { userIds, normalizedPhone } = await resolveUserIds(merchantId, customer);
  const { emails, customerIds, phones } = await identifiersFor(merchantId, userIds, customer, normalizedPhone);
  // Order events can name a customer we have no user for (no usable phone).
  const orderEvents = await customerOrderEvents(merchantId, { emails, customerIds, phones });

  if (userIds.length === 0) {
    logger.info({ jobId, shopDomain }, '[GDPR] Customer data request matched no local users.');
  }

  // Every matched record (by Shopify id, email and phone), not only the
  // first: one export row each, so a later redact can delete them by user.
  // `customer` lets that redact find a row without a user as well.
  const requestedAt = new Date().toISOString();
  const rows = [];
  for (const userId of userIds.length > 0 ? userIds : [null]) {
    rows.push({
      merchant_id: merchantId,
      user_id: userId,
      source: 'shopify_customers_data_request',
      shop_domain: shopDomain,
      status: 'ready',
      payload: {
        customer: {
          shopify_customer_id: customer?.id?.toString() ?? null,
          email: customer?.email?.trim().toLowerCase() ?? null,
          phone: normalizedPhone,
        },
        ...(userId ? await exportUserData(userId) : {}),
        order_events: orderEvents,
      },
      requested_at: requestedAt,
    });
  }

  const { error: persistError } = await supabase.from('gdpr_exports').insert(rows);

  if (persistError) {
    throw new Error(`Failed to persist GDPR export: ${persistError.message}`);
  }

  await invalidateMerchantOverviewCache(merchantId).catch(() => undefined);
  await notifyMerchantOfDataRequest(merchantId);
}

/** The payload's identifiers plus the matched users' own stored ones. */
async function identifiersFor(
  merchantId: string,
  userIds: string[],
  customer: ShopifyCustomerPayload | null,
  normalizedPhone: string | null
) {
  const stored = await collectCustomerIdentifiers(getSupabaseServiceClient(), merchantId, userIds);
  const email = customer?.email?.trim().toLowerCase();
  const customerId = customer?.id?.toString();
  return mergeIdentifiers(stored, {
    phones: normalizedPhone ? [normalizedPhone] : [],
    // As sent too: stored events keep the e-mail's original case.
    emails: email ? [email, customer!.email!.trim()] : [],
    customerIds: customerId ? [customerId] : [],
  });
}

async function customerOrderEvents(merchantId: string, ids: CustomerIdentifiers) {
  const matches = [
    ...ids.customerIds.map((shopify_customer_id) => ({ shopify_customer_id })),
    ...ids.emails.map((email) => ({ email })),
    ...ids.phones.map((phone) => ({ phone })),
  ];
  const found = new Map<string, unknown>();
  for (const customer of matches) {
    const { data, error } = await getSupabaseServiceClient()
      .from('external_events')
      .select('id, event_type, received_at, payload')
      .eq('merchant_id', merchantId)
      .contains('payload', { customer })
      .limit(500);
    if (error) throw new Error(`[GDPR] Failed loading order events: ${error.message}`);
    for (const row of data || []) found.set((row as { id: string }).id, row);
  }
  return [...found.values()];
}

async function processCustomersRedact(
  jobId: string,
  merchantId: string,
  payload: ShopifyGdprPayload
) {
  const supabase = getSupabaseServiceClient();
  const customer = payload.customer || null;
  const { userIds, normalizedPhone } = await resolveUserIds(merchantId, customer);
  if (userIds.length === 0) {
    // Not the end: orders without a usable phone leave no user, only events
    // holding the customer's name and e-mail. Those are erased below.
    logger.info({ jobId, shopDomain: payload.shop_domain }, '[GDPR] Customer redact matched no local users.');
  }

  // The payload's phone is not the only one: the matched users' own stored
  // numbers (decrypted) key the WhatsApp inbox/outbox and order events too.
  const identifiers = await identifiersFor(merchantId, userIds, customer, normalizedPhone);
  await eraseCustomerRecords(supabase, merchantId, userIds, identifiers);
}

async function processShopRedact(merchantId: string) {
  await permanentlyDeleteMerchantData(merchantId);
}

export async function processShopifyGdprJob(
  jobId: string,
  jobType: ShopifyGdprJobType,
  payload: ShopifyGdprPayload,
  merchantId?: string | null
) {
  const supabase = getSupabaseServiceClient();
  const resolvedMerchantId = merchantId || (await resolveMerchantId(payload.shop_domain || null));

  if (!resolvedMerchantId) {
    logger.warn(
      { jobId, jobType, shopDomain: payload.shop_domain },
      '[GDPR] No merchant found for job.'
    );
    return;
  }

  switch (jobType) {
    case 'customers_data_request':
      await processCustomersDataRequest(jobId, resolvedMerchantId, payload);
      return;
    case 'customers_redact':
      await processCustomersRedact(jobId, resolvedMerchantId, payload);
      return;
    case 'shop_redact':
      await processShopRedact(resolvedMerchantId);
      return;
    default:
      await supabase
        .from('gdpr_jobs')
        .update({
          status: 'failed',
          last_error: `Unsupported GDPR job type: ${jobType}`,
          updated_at: new Date().toISOString(),
        })
        .eq('id', jobId);
      throw new Error(`Unsupported GDPR job type: ${jobType}`);
  }
}
