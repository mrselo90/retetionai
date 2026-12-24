/**
 * Merchant routes
 * CRUD operations for merchant profile and settings
 */

import { Hono } from 'hono';
import {
  appendAiDisclosure,
  aiDisclosureFor,
  buildBuiltInWelcome,
  getSupabaseServiceClient,
  logger,
  MESSAGE_LANGUAGES,
} from '@recete/shared';
import { authMiddleware } from '../middleware/auth.js';
import { getMerchantBotInfo, setMerchantBotInfoKey } from '../lib/botInfo.js';
import { SYSTEM_GUARDRAILS, type CustomGuardrail } from '../lib/guardrails.js';
import { invalidateApiCache, invalidateMerchantOverviewCache } from '../lib/cache.js';
import { MultiLangChunkShadowWriteService } from '../lib/multiLangRag/chunkShadowWriteService.js';
import { ShopSettingsService } from '../lib/multiLangRag/shopSettingsService.js';
import { normalizeLangCode } from '../lib/multiLangRag/utils.js';
import { buildProductKnowledgeHealthMap, summarizeMerchantKnowledgeHealth } from '../lib/knowledgeHealth.js';
import { clearMerchantDataKeepMerchant, DataDeletionError } from '../lib/dataDeletion.js';
import { mergePersonaSettings } from '../lib/personaSettings.js';

const merchants = new Hono();

// All routes require authentication
merchants.use('/*', authMiddleware);

function triggerLanguageBackfill(merchantId: string, reason: { added: string[]; removed: string[] }) {
  void (async () => {
    await invalidateApiCache(`products:${merchantId}`);
    const serviceClient = getSupabaseServiceClient();
    const syncService = new MultiLangChunkShadowWriteService();
    const { data: products, error } = await serviceClient
      .from('products')
      .select('id')
      .eq('merchant_id', merchantId);

    if (error) {
      logger.warn({ error: error.message, merchantId, reason }, 'Failed to start language backfill');
      return;
    }

    for (const product of products || []) {
      try {
        await syncService.syncProduct(merchantId, String(product.id));
      } catch (syncError) {
        logger.warn(
          {
            error: syncError instanceof Error ? syncError.message : 'unknown',
            merchantId,
            productId: product.id,
            reason,
          },
          'Product language backfill failed',
        );
      }
    }

    logger.info(
      { merchantId, productCount: (products || []).length, reason },
      'Product language backfill completed',
    );
    await invalidateApiCache(`products:${merchantId}`);
  })();
}

/**
 * Get Current Merchant (Protected)
 * GET /api/merchants/me
 */
merchants.get('/me', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;

    const serviceClient = getSupabaseServiceClient();
    const { data: merchant, error } = await serviceClient
      .from('merchants')
      .select('id, name, persona_settings, notification_phone, subscription_status, subscription_plan, trial_ends_at, created_at, updated_at')
      .eq('id', merchantId)
      .single();

    if (error || !merchant) {
      return c.json({ error: 'Merchant not found' }, 404);
    }

    return c.json({ merchant });
  } catch (error) {
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

/**
 * Update Current Merchant (Protected)
 * PUT /api/merchants/me
 */
merchants.put('/me', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const body = await c.req.json();

    // Validate allowed fields
    const allowedFields = ['name', 'persona_settings', 'notification_phone'];
    const updates: Record<string, any> = {};

    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || body.name.trim().length === 0) {
        return c.json({ error: 'Name must be a non-empty string' }, 400);
      }
      updates.name = body.name.trim();
    }

    if (body.persona_settings !== undefined) {
      if (typeof body.persona_settings !== 'object' || Array.isArray(body.persona_settings)) {
        return c.json({ error: 'persona_settings must be an object' }, 400);
      }

      // Merge, do not replace. Callers send only the keys they own — the web
      // settings page sends seven — and a wholesale replace silently wiped
      // everything else in the blob: ai_vision_enabled (a paid add-on),
      // whatsapp_sender_mode, default_language, contact_phone and
      // onboarding_settings_configured_at. The Shopify app already merges
      // (persistMessagingSetup); this brings the standalone path in line.
      const { data: existing } = await getSupabaseServiceClient()
        .from('merchants')
        .select('persona_settings')
        .eq('id', merchantId)
        .maybeSingle();

      const currentPersona =
        existing?.persona_settings && typeof existing.persona_settings === 'object' && !Array.isArray(existing.persona_settings)
          ? existing.persona_settings as Record<string, unknown>
          : {};

      // A key sent as null is removed, so clearing a field (bot name,
      // welcome template) actually clears it instead of keeping the old value.
      updates.persona_settings = mergePersonaSettings(currentPersona, body.persona_settings);
    }

    if (body.notification_phone !== undefined) {
      // Allow empty string to clear the field
      updates.notification_phone = body.notification_phone?.trim() || null;
    }

    if (Object.keys(updates).length === 0) {
      return c.json({ error: 'No valid fields to update' }, 400);
    }

    const serviceClient = getSupabaseServiceClient();
    const { data: merchant, error } = await serviceClient
      .from('merchants')
      .update(updates)
      .eq('id', merchantId)
      .select('id, name, persona_settings, notification_phone, subscription_status, subscription_plan, trial_ends_at, created_at, updated_at')
      .single();

    if (error) {
      return c.json({ error: 'Failed to update merchant' }, 500);
    }

    await invalidateMerchantOverviewCache(merchantId);

    return c.json({ merchant });
  } catch (error) {
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

/**
 * Get customer reply language settings (per shop/merchant)
 * GET /api/merchants/me/multi-lang-rag-settings
 */
merchants.get('/me/multi-lang-rag-settings', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const service = new ShopSettingsService();
    const settings = await service.getOrCreate(merchantId);
    return c.json({ settings });
  } catch (error) {
    logger.error({ error, merchantId: c.get('merchantId') }, 'Failed to load language settings');
    return c.json({ error: 'Failed to load language settings' }, 500);
  }
});

/**
 * Update customer reply language settings (per shop/merchant)
 * PUT /api/merchants/me/multi-lang-rag-settings
 */
merchants.put('/me/multi-lang-rag-settings', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const body = await c.req.json().catch(() => ({}));

    const patch: Record<string, any> = {};
    if (body.default_source_lang !== undefined) {
      if (typeof body.default_source_lang !== 'string' || !body.default_source_lang.trim()) {
        return c.json({ error: 'default_source_lang must be a non-empty string' }, 400);
      }
      patch.default_source_lang = body.default_source_lang;
    }

    if (body.enabled_langs !== undefined) {
      if (!Array.isArray(body.enabled_langs) || body.enabled_langs.some((x: unknown) => typeof x !== 'string')) {
        return c.json({ error: 'enabled_langs must be an array of language codes' }, 400);
      }
      patch.enabled_langs = body.enabled_langs;
    }

    if (body.multi_lang_rag_enabled !== undefined) {
      if (typeof body.multi_lang_rag_enabled !== 'boolean') {
        return c.json({ error: 'multi_lang_rag_enabled must be a boolean' }, 400);
      }
      patch.multi_lang_rag_enabled = true;
    }

    if (Object.keys(patch).length === 0) {
      return c.json({ error: 'No valid fields to update' }, 400);
    }

    const service = new ShopSettingsService();
    const previous = await service.getOrCreate(merchantId);
    const settings = await service.update(merchantId, patch);
    await invalidateApiCache(`products:${merchantId}`);
    const previousLangs = new Set((previous.enabled_langs || []).map((lang) => normalizeLangCode(lang)));
    const nextLangs = new Set((settings.enabled_langs || []).map((lang) => normalizeLangCode(lang)));
    const addedLangs = [...nextLangs].filter((lang) => !previousLangs.has(lang));
    const removedLangs = [...previousLangs].filter((lang) => !nextLangs.has(lang));
    const backfillTriggered = addedLangs.length > 0 || removedLangs.length > 0;

    if (backfillTriggered) {
      triggerLanguageBackfill(merchantId, {
        added: addedLangs,
        removed: removedLangs,
      });
    }

    return c.json({
      settings,
      backfillTriggered,
      addedLangs,
      removedLangs,
    });
  } catch (error) {
    logger.error({ error, merchantId: c.get('merchantId') }, 'Failed to update language settings');
    return c.json({ error: 'Failed to update language settings' }, 500);
  }
});

/**
 * Get Guardrails (system read-only + merchant custom)
 * GET /api/merchants/me/guardrails
 */
merchants.get('/me/guardrails', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const serviceClient = getSupabaseServiceClient();
    const { data: merchant, error } = await serviceClient
      .from('merchants')
      .select('guardrail_settings')
      .eq('id', merchantId)
      .single();

    if (error) {
      logger.error({ code: error.code, message: error.message, merchantId }, 'Failed to load guardrails');
      return c.json({ error: 'Failed to load guardrails', message: 'Failed to load guardrails' }, 500);
    }
    if (!merchant) {
      return c.json({ error: 'Merchant not found' }, 404);
    }

    const settings = (merchant.guardrail_settings as { custom_guardrails?: CustomGuardrail[] }) ?? {};
    const customGuardrails = Array.isArray(settings.custom_guardrails) ? settings.custom_guardrails : [];

    return c.json({
      system_guardrails: SYSTEM_GUARDRAILS,
      custom_guardrails: customGuardrails,
    });
  } catch (error) {
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

/**
 * Update Custom Guardrails
 * PUT /api/merchants/me/guardrails
 * Body: { custom_guardrails: CustomGuardrail[] }
 */
merchants.put('/me/guardrails', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const body = (await c.req.json()) as { custom_guardrails?: unknown[] };

    if (!body || !Array.isArray(body.custom_guardrails)) {
      return c.json({ error: 'custom_guardrails must be an array' }, 400);
    }

    const normalized: CustomGuardrail[] = [];
    for (let i = 0; i < body.custom_guardrails.length; i++) {
      const r = body.custom_guardrails[i] as Record<string, unknown>;
      if (!r || typeof r.name !== 'string' || r.name.trim() === '') {
        return c.json({ error: `custom_guardrails[${i}].name is required and must be a non-empty string` }, 400);
      }
      const apply_to = r.apply_to as string;
      if (apply_to !== 'user_message' && apply_to !== 'ai_response' && apply_to !== 'both') {
        return c.json({ error: `custom_guardrails[${i}].apply_to must be user_message, ai_response, or both` }, 400);
      }
      const match_type = r.match_type as string;
      if (match_type !== 'keywords' && match_type !== 'phrase') {
        return c.json({ error: `custom_guardrails[${i}].match_type must be keywords or phrase` }, 400);
      }
      let value: string[] | string;
      if (match_type === 'phrase') {
        value = typeof r.value === 'string' ? r.value.trim() : (Array.isArray(r.value) ? String((r.value as unknown[])[0] ?? '').trim() : '');
        if (!value) {
          return c.json({ error: `custom_guardrails[${i}].value must be a non-empty string for phrase` }, 400);
        }
      } else {
        const raw = r.value;
        if (Array.isArray(raw)) {
          value = raw.map((v) => (typeof v === 'string' ? v.trim() : String(v).trim())).filter(Boolean);
        } else if (typeof raw === 'string') {
          value = raw.split(',').map((s) => s.trim()).filter(Boolean);
        } else {
          return c.json({ error: `custom_guardrails[${i}].value must be a string (comma-separated) or array of strings for keywords` }, 400);
        }
        if (value.length === 0) {
          return c.json({ error: `custom_guardrails[${i}].value must have at least one keyword` }, 400);
        }
      }
      const action = r.action as string;
      if (action !== 'block' && action !== 'escalate') {
        return c.json({ error: `custom_guardrails[${i}].action must be block or escalate` }, 400);
      }
      const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `custom-${Date.now()}-${i}`;
      normalized.push({
        id,
        name: (r.name as string).trim(),
        description: typeof r.description === 'string' ? (r.description as string).trim() : undefined,
        apply_to: apply_to as 'user_message' | 'ai_response' | 'both',
        match_type: match_type as 'keywords' | 'phrase',
        value,
        action: action as 'block' | 'escalate',
        suggested_response: typeof r.suggested_response === 'string' ? (r.suggested_response as string).trim() : undefined,
      });
    }

    const serviceClient = getSupabaseServiceClient();
    const { data: merchant, error } = await serviceClient
      .from('merchants')
      .update({ guardrail_settings: { custom_guardrails: normalized } })
      .eq('id', merchantId)
      .select('guardrail_settings')
      .single();

    if (error) {
      logger.error({ code: error.code, message: error.message, merchantId }, 'Failed to update guardrails');
      return c.json({ error: 'Failed to update guardrails', message: 'Failed to update guardrails' }, 500);
    }

    const settings = (merchant?.guardrail_settings as { custom_guardrails?: CustomGuardrail[] }) ?? {};
    return c.json({
      system_guardrails: SYSTEM_GUARDRAILS,
      custom_guardrails: Array.isArray(settings.custom_guardrails) ? settings.custom_guardrails : [],
    });
  } catch (error) {
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

/**
 * Clear merchant operational data but keep merchant identity/bootstrap row.
 * DELETE /api/merchants/me/data-reset
 */
merchants.delete('/me/data-reset', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const body = await c.req.json().catch(() => ({} as any));
    const confirm = body?.confirm === true;
    if (!confirm) {
      return c.json({ error: 'Deletion must be confirmed' }, 400);
    }

    try {
      await clearMerchantDataKeepMerchant(merchantId);
    } catch (error) {
      // Some data may already be gone; caches must not keep serving it.
      await invalidateApiCache(`products:${merchantId}`).catch(() => undefined);
      await invalidateMerchantOverviewCache(merchantId).catch(() => undefined);
      if (error instanceof DataDeletionError) {
        logger.error(
          { merchantId, step: error.step, completedSteps: error.completedSteps, detail: error.message },
          'Merchant data reset stopped part way'
        );
        // Every step is idempotent: running the reset again finishes the job.
        return c.json(
          {
            error: 'Failed to reset merchant data',
            failed_step: error.step,
            completed_steps: error.completedSteps,
            retryable: true,
          },
          500
        );
      }
      throw error;
    }
    await invalidateApiCache(`products:${merchantId}`);
    await invalidateMerchantOverviewCache(merchantId);

    return c.json({
      ok: true,
      message: 'Merchant operational data was deleted. Merchant record is preserved.',
    });
  } catch (error) {
    logger.error({ err: error }, 'Merchant data reset failed');
    return c.json({ error: 'Failed to reset merchant data' }, 500);
  }
});

/**
 * The built-in welcome, per language, for the Shopify app's welcome step
 * preview. A store that leaves its welcome template empty sends this, with the
 * ordered products' usage notes; the preview uses two of its own products.
 * GET /api/merchants/me/welcome-preview
 */
merchants.get('/me/welcome-preview', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const serviceClient = getSupabaseServiceClient();
    const { data, error } = await serviceClient
      .from('product_instructions')
      .select('usage_instructions, recipe_summary, products!inner(name)')
      .eq('merchant_id', merchantId)
      .not('usage_instructions', 'is', null)
      .order('updated_at', { ascending: false })
      .limit(2);
    if (error) throw error;

    const sample = (data || [])
      .filter((row: any) => String(row.usage_instructions || '').trim())
      .map((row: any) => ({
        product_name: row.products?.name ?? null,
        usage_instructions: row.usage_instructions,
        recipe_summary: row.recipe_summary ?? null,
      }));
    const builtIn: Record<string, string> = {};
    const aiNote: Record<string, string> = {};
    for (const language of MESSAGE_LANGUAGES) {
      builtIn[language] = appendAiDisclosure(buildBuiltInWelcome(language, sample), language);
      aiNote[language] = aiDisclosureFor(language);
    }
    return c.json({ builtIn, aiNote, sampleProducts: sample.map((row) => row.product_name).filter(Boolean) });
  } catch (error) {
    logger.error({ error }, 'welcome preview failed');
    return c.json({ error: 'Internal server error' }, 500);
  }
});

/**
 * Get Bot Info (AI guidelines, brand, recipes overview)
 * GET /api/merchants/me/bot-info
 */
merchants.get('/me/bot-info', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const botInfo = await getMerchantBotInfo(merchantId);
    return c.json({ botInfo });
  } catch (error) {
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

/**
 * Set Bot Info: one key or bulk
 * PUT /api/merchants/me/bot-info
 * Body (one key): { key: string, value: string }
 * Body (bulk): { botInfo: Record<string, string> } — e.g. { botInfo: { brand_guidelines: '...', bot_boundaries: '...' } }
 * Suggested keys: brand_guidelines, bot_boundaries, recipe_overview, custom_instructions
 */
merchants.put('/me/bot-info', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const body = await c.req.json() as { key?: string; value?: string; botInfo?: Record<string, string> };

    if (body.botInfo && typeof body.botInfo === 'object') {
      for (const [key, value] of Object.entries(body.botInfo)) {
        if (key.trim()) await setMerchantBotInfoKey(merchantId, key.trim(), typeof value === 'string' ? value : '');
      }
    } else if (typeof body.key === 'string' && body.key.trim() !== '') {
      const value = typeof body.value === 'string' ? body.value : '';
      await setMerchantBotInfoKey(merchantId, body.key.trim(), value);
    } else {
      return c.json({ error: 'Provide either { key, value } or { botInfo: { ... } }' }, 400);
    }

    const botInfo = await getMerchantBotInfo(merchantId);
    return c.json({ botInfo });
  } catch (error) {
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

/**
 * Get Dashboard Statistics (Protected)
 * GET /api/merchants/me/stats
 * Returns KPIs and recent activity for dashboard
 */
merchants.get('/me/stats', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const serviceClient = getSupabaseServiceClient();

    // Get current month start
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

    // Total Orders (this month)
    const { count: ordersCount } = await serviceClient
      .from('orders')
      .select('*', { count: 'exact', head: true })
      .eq('merchant_id', merchantId)
      .gte('created_at', monthStart);

    /*
     * Consented users — the dashboard's "Active Customers" KPI.
     *
     * This filtered on consent_status = 'active', a value nothing in the codebase
     * ever writes: the schema documents 'pending' | 'opt_in' | 'opt_out', and
     * 'opt_in' is what the ingest path writes and what deliveryTemplateService
     * requires before sending. So the headline KPI on the merchant's first screen
     * was permanently 0 while the customers list showed real people.
     */
    const { count: activeUsersCount } = await serviceClient
      .from('users')
      .select('*', { count: 'exact', head: true })
      .eq('merchant_id', merchantId)
      .eq('consent_status', 'opt_in');

    // Messages Sent (this month) - count scheduled_tasks via users with merchant_id
    const { count: messagesCount } = await serviceClient
      .from('scheduled_tasks')
      .select('*, users!inner(merchant_id)', { count: 'exact', head: true })
      .eq('users.merchant_id', merchantId)
      .eq('status', 'completed')
      .gte('created_at', monthStart);

    // Total Products
    const { count: productsCount } = await serviceClient
      .from('products')
      .select('*', { count: 'exact', head: true })
      .eq('merchant_id', merchantId);

    const { data: productRows } = await serviceClient
      .from('products')
      .select('id, name, raw_text, enriched_text')
      .eq('merchant_id', merchantId);

    // Response Rate — counts only (this loaded every conversation with its full
    // history). Answered = the history holds a second message.
    const [{ count: totalConversationCount }, { count: answeredConversationCount }] = await Promise.all([
      serviceClient
        .from('conversations')
        .select('id, users!inner(merchant_id)', { count: 'exact', head: true })
        .eq('users.merchant_id', merchantId),
      serviceClient
        .from('conversations')
        .select('id, users!inner(merchant_id)', { count: 'exact', head: true })
        .eq('users.merchant_id', merchantId)
        .not('history->1', 'is', null),
    ]);

    const totalConversations = totalConversationCount || 0;
    const conversationsWithResponse = answeredConversationCount || 0;
    const responseRate = totalConversations > 0
      ? Math.round((conversationsWithResponse / totalConversations) * 100)
      : 0;

    // Recent Orders (last 5)
    const { data: recentOrders } = await serviceClient
      .from('orders')
      .select('id, external_order_id, status, created_at, delivery_date')
      .eq('merchant_id', merchantId)
      .order('created_at', { ascending: false })
      .limit(5);

    // Recent Conversations (last 5) - via users.merchant_id join
    const { data: recentConvData } = await serviceClient
      .from('conversations')
      .select('id, user_id, updated_at, history, conversation_status, users!inner(merchant_id)')
      .eq('users.merchant_id', merchantId)
      .order('updated_at', { ascending: false })
      .limit(5);

    const recentConversations = (recentConvData || []).map(c => ({
      id: c.id,
      user_id: c.user_id,
      last_message_at: c.updated_at,
      message_count: Array.isArray(c.history) ? c.history.length : 0,
      // Who is answering ('ai' | 'human' | 'resolved'). This sent current_state,
      // which holds the last message's intent ("question"), not a status.
      status: c.conversation_status || 'ai',
    }));

    // Critical Alerts
    const alerts: Array<{
      type: string;
      message: string;
      severity: 'error' | 'warning' | 'info';
      provider?: string;
    }> = [];

    // Check integrations status
    const { data: integrations } = await serviceClient
      .from('integrations')
      .select('id, provider, status')
      .eq('merchant_id', merchantId);

    integrations?.forEach((integration) => {
      if (integration.status === 'error') {
        alerts.push({
          type: 'integration_error',
          // `message` is kept for older clients; the dashboard now builds its own
          // translated sentence from `type` + `provider` instead of showing this
          // hardcoded English text inside an otherwise-localized banner.
          message: `Integration error with ${integration.provider}`,
          severity: 'error',
          provider: integration.provider,
        });
      }
    });

    // Check if no integrations
    if (!integrations || integrations.length === 0) {
      alerts.push({
        type: 'no_integration',
        message: 'No integrations added yet',
        severity: 'warning',
      });
    }

    // Check if no products
    if (productsCount === 0) {
      alerts.push({
        type: 'no_products',
        message: 'No products added yet',
        severity: 'info',
      });
    }

    const productKnowledgeHealthMap = await buildProductKnowledgeHealthMap(
      serviceClient,
      merchantId,
      productRows || [],
    );
    const knowledgeHealth = summarizeMerchantKnowledgeHealth(productRows || [], productKnowledgeHealthMap);

    return c.json({
      kpis: {
        totalOrders: ordersCount || 0,
        activeUsers: activeUsersCount || 0,
        messagesSent: messagesCount || 0,
        totalProducts: productsCount || 0,
        responseRate,
      },
      knowledgeHealth,
      recentActivity: {
        orders: recentOrders || [],
        conversations: recentConversations || [],
      },
      alerts,
    });
  } catch (error) {
    logger.error({ error }, 'Dashboard stats error');
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

export default merchants;
