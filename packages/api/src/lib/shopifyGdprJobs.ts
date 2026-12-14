import { getSupabaseServiceClient, logger } from '@recete/shared';
import { permanentlyDeleteMerchantData } from './dataDeletion.js';
import { findShopifyIntegration } from './shopifyIntegrationLookup.js';
import { normalizeAndHashPhone } from './phoneLookup.js';
import { exportUserData } from './dataExport.js';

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
        { phoneError, merchantId, customerPhone },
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
  const { userIds } = await resolveUserIds(merchantId, customer);

  if (userIds.length === 0) {
    logger.warn(
      { jobId, shopDomain },
      '[GDPR] Customer data request did not match any local users.'
    );
    return;
  }

  // Every matched record (by Shopify id, email and phone), not only the
  // first: one export row each, so a later redact can delete them by user.
  const requestedAt = new Date().toISOString();
  const rows = [];
  for (const userId of userIds) {
    rows.push({
      merchant_id: merchantId,
      user_id: userId,
      source: 'shopify_customers_data_request',
      shop_domain: shopDomain,
      status: 'ready',
      payload: await exportUserData(userId),
      requested_at: requestedAt,
    });
  }

  const { error: persistError } = await supabase.from('gdpr_exports').insert(rows);

  if (persistError) {
    throw new Error(`Failed to persist GDPR export: ${persistError.message}`);
  }
}

/** Throws when a redact step fails, so the job isn't marked done with data left. */
function mustSucceed(step: string, result: { error: { message: string } | null }) {
  if (result.error) throw new Error(`[GDPR] Redact step "${step}" failed: ${result.error.message}`);
}

async function processCustomersRedact(
  jobId: string,
  merchantId: string,
  payload: ShopifyGdprPayload
) {
  const supabase = getSupabaseServiceClient();
  const shopDomain = payload.shop_domain || null;
  const customer = payload.customer || null;
  const customerId = customer?.id?.toString() || null;
  const customerEmail =
    typeof customer?.email === 'string' ? customer.email.trim().toLowerCase() : null;

  const { userIds, normalizedPhone } = await resolveUserIds(merchantId, customer);
  if (userIds.length === 0) {
    logger.warn(
      { jobId, shopDomain, customerId, customerEmail },
      '[GDPR] Customer redact request did not match any local users.'
    );
    return;
  }

  if (normalizedPhone) {
    mustSucceed(
      'whatsapp_inbound_events',
      await supabase
        .from('whatsapp_inbound_events')
        .delete()
        .eq('merchant_id', merchantId)
        .eq('from_phone', normalizedPhone)
    );
  }

  mustSucceed(
    'whatsapp_outbound_events',
    await supabase.from('whatsapp_outbound_events').delete().eq('merchant_id', merchantId).in('user_id', userIds)
  );

  mustSucceed(
    'conversations',
    await supabase.from('conversations').delete().eq('merchant_id', merchantId).in('user_id', userIds)
  );

  if (customerId) {
    mustSucceed(
      'external_events by customer id',
      await supabase
        .from('external_events')
        .delete()
        .eq('merchant_id', merchantId)
        .contains('payload', { customer: { shopify_customer_id: customerId } })
    );
  }

  if (customerEmail) {
    mustSucceed(
      'external_events by email',
      await supabase
        .from('external_events')
        .delete()
        .eq('merchant_id', merchantId)
        .contains('payload', { customer: { email: customerEmail } })
    );
  }

  if (normalizedPhone) {
    mustSucceed(
      'external_events by phone',
      await supabase
        .from('external_events')
        .delete()
        .eq('merchant_id', merchantId)
        .contains('payload', { customer: { phone: normalizedPhone } })
    );
  }

  // Exports hold a copy of the customer's data, and their user_id is only
  // set to null when the user row goes (migration 028), so they would outlive it.
  mustSucceed(
    'gdpr_exports',
    await supabase.from('gdpr_exports').delete().eq('merchant_id', merchantId).in('user_id', userIds)
  );

  mustSucceed('users', await supabase.from('users').delete().eq('merchant_id', merchantId).in('id', userIds));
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
