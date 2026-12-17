import { getSupabaseServiceClient, logger, unlinkWhatsAppBestEffort } from '@recete/shared';
import {
  collectCustomerIdentifiers,
  eraseCustomerRecords,
  isMissingTableError,
  mergeIdentifiers,
} from './customerErasure.js';

/*
 * Deletion is permanent. There used to be a "soft delete" that wrote a
 * `deleted_at` column no migration creates and that nothing ever purged, so a
 * request either failed or was acknowledged and never carried out. GDPR
 * deletion requests now always take the permanent path below.
 */

type SupabaseClient = ReturnType<typeof getSupabaseServiceClient>;
type StepError = { message: string; code?: string } | null;

/** A deletion that stopped part way: which step failed and which ran before it. */
export class DataDeletionError extends Error {
  constructor(
    readonly step: string,
    readonly completedSteps: string[],
    detail: string
  ) {
    super(`Failed to delete ${step}: ${detail}`);
    this.name = 'DataDeletionError';
  }
}

type Step = {
  name: string;
  run: (supabase: SupabaseClient, merchantId: string) => PromiseLike<{ error: StepError }>;
};

const byMerchant = (table: string, column = 'merchant_id'): Step => ({
  name: table,
  run: (supabase, merchantId) => supabase.from(table).delete().eq(column, merchantId),
});

/**
 * Merchant-scoped tables in delete order, children first. The first three have
 * foreign keys to conversations/orders/products/users/integrations without
 * ON DELETE CASCADE (migrations 009, 011), so they must go before those.
 * Only tables that have the named column are listed (platform_ai_settings and
 * subscription_plans are global; shop_settings is keyed by shop_id).
 */
const MERCHANT_DATA_STEPS: Step[] = [
  byMerchant('return_prevention_attempts'),
  byMerchant('feedback_requests'),
  byMerchant('abandoned_carts'),
  byMerchant('analytics_events'),
  byMerchant('ai_usage_events'),
  byMerchant('delivery_template_events'),
  byMerchant('whatsapp_outbound_events'),
  byMerchant('whatsapp_inbound_events'),
  byMerchant('product_instructions'),
  byMerchant('sync_jobs'),
  byMerchant('scheduled_tasks'),
  byMerchant('conversations'),
  byMerchant('orders'),
  byMerchant('external_events'),
  byMerchant('gdpr_exports'),
  // Conversations, orders and tasks written without merchant_id cascade from users.
  byMerchant('users'),
  byMerchant('product_fact_evidence'),
  byMerchant('product_facts'),
  byMerchant('knowledge_chunks_i18n', 'shop_id'),
  byMerchant('product_i18n', 'shop_id'),
  byMerchant('knowledge_chunks'),
  byMerchant('products'),
  byMerchant('integrations'),
];

/**
 * Runs the steps in order. A missing table means there is nothing to delete
 * there; any other error stops the run with the failing step named.
 */
async function runSteps(
  supabase: SupabaseClient,
  merchantId: string,
  steps: Step[],
  completed: string[] = []
): Promise<string[]> {
  for (const step of steps) {
    const { error } = await step.run(supabase, merchantId);
    if (error && !isMissingTableError(error)) {
      throw new DataDeletionError(step.name, [...completed], error.message);
    }
    completed.push(step.name);
  }
  return completed;
}

/**
 * Permanently delete merchant data
 * WARNING: This is irreversible!
 */
export async function permanentlyDeleteMerchantData(merchantId: string): Promise<void> {
  const supabase = getSupabaseServiceClient();

  // Unlink the store's WhatsApp number first: the connection row goes with
  // the merchant (on delete cascade), and without it the worker could no
  // longer find the session to log out.
  if (!(await unlinkWhatsAppBestEffort(merchantId))) {
    logger.warn({ merchantId }, 'Data deletion: WhatsApp session could not be unlinked');
  }

  const completed = await runSteps(supabase, merchantId, MERCHANT_DATA_STEPS);

  // Everything else merchant-scoped (settings, addons, usage, members, GDPR
  // jobs, WhatsApp connection) cascades with the merchant row.
  await runSteps(
    supabase,
    merchantId,
    [{ name: 'merchants', run: (s, id) => s.from('merchants').delete().eq('id', id) }],
    completed
  );
}

/**
 * Steps for the admin data reset. It keeps the merchant row, its billing state
 * (subscription, add-ons, usage counters: those follow the Shopify
 * subscription, not the data) and the GDPR job log.
 */
const MERCHANT_RESET_STEPS: Step[] = [
  ...MERCHANT_DATA_STEPS,
  byMerchant('merchant_bot_info'),
  byMerchant('merchant_members'),
  byMerchant('shop_settings', 'shop_id'),
];

/**
 * Clear merchant operational data while preserving the merchant record itself.
 * This is intended for admin reset flows where merchant identity/bootstrap must stay.
 *
 * The settings reset runs first: it is the step a constraint can reject, and
 * when it does nothing has been deleted yet. The deletes after it are
 * idempotent, so a run that stops part way (DataDeletionError names the step)
 * is completed by running it again.
 */
export async function clearMerchantDataKeepMerchant(merchantId: string): Promise<string[]> {
  const supabase = getSupabaseServiceClient();

  const resetSettings: Step = {
    name: 'merchant settings',
    run: (s, id) =>
      s
        .from('merchants')
        .update({
          persona_settings: {},
          notification_phone: null,
          guardrail_settings: { custom_guardrails: [] },
        })
        .eq('id', id),
  };

  return runSteps(supabase, merchantId, [resetSettings, ...MERCHANT_RESET_STEPS]);
}

/**
 * Permanently delete one end user's data: rows keyed by user_id and rows keyed
 * by their phone, email or Shopify id (WhatsApp inbox/outbox, order events).
 */
export async function permanentlyDeleteUserData(userId: string, merchantId: string): Promise<void> {
  const supabase = getSupabaseServiceClient();
  const stored = await collectCustomerIdentifiers(supabase, merchantId, [userId]);
  await eraseCustomerRecords(supabase, merchantId, [userId], mergeIdentifiers(stored));
}
