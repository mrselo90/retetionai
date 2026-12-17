/**
 * What a store can see and try before it picks a plan, for the Shopify app's
 * home page. Mounted at /api/preview.
 *
 *   GET  /               preview state: allowance left, the products drafted
 *                        here and their messages, test messages sent today
 *   POST /drafts         draft the post-delivery guidance for up to
 *                        PREVIEW_LIMITS.drafts products (lifetime)
 *   POST /answer         answer a customer-style question about one product,
 *                        up to PREVIEW_LIMITS.questions (lifetime)
 *   POST /test-message   send the welcome message for one product to the
 *                        store's own linked number, OWNER_TEST_MESSAGES_PER_DAY
 *
 * The paid-plan gate on the regular AI routes (requirePaidSubscription) is
 * untouched: these routes are separate and metered by migration 056's
 * allowance instead. Each preview call is at most one model call.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import {
  appendAiDisclosure,
  buildBuiltInWelcome,
  getSupabaseServiceClient,
  getWhatsAppConnection,
  logger,
  MESSAGE_LANGUAGES,
  recordFunnelEvent,
  WHATSAPP_PROVIDER,
  type MessageLanguage,
  type WelcomeInstruction,
} from '@recete/shared';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validation.js';
import { draftProductInstructions } from '../lib/llm/draftInstructions.js';
import { generateGroundedProductAnswer } from '../lib/groundedAnswer.js';
import { getMerchantBotInfo } from '../lib/botInfo.js';
import { DENSE_SIMILARITY_FLOOR } from '../lib/ragRetrievalPolicy.js';
import { detectLanguage } from '../lib/i18n.js';
import { sendTrackedWhatsAppMessage } from '../lib/whatsappOutbox.js';
import {
  addPreviewDraftKeys,
  consumePreviewAllowance,
  getPreviewUsage,
  OWNER_TEST_MESSAGES_PER_DAY,
  PREVIEW_LIMIT_MESSAGE,
  PREVIEW_LIMITS,
  releasePreviewAllowance,
  type PreviewUsage,
} from '../lib/previewAllowance.js';

const preview = new Hono();
preview.use('/*', authMiddleware);

/** Outbox kind of the owner's test message: not a customer message, never billed. */
export const OWNER_TEST_MESSAGE_KIND = 'owner_test' as const;

type DraftedProduct = {
  productId: string;
  key: string;
  name: string;
  usage_instructions: string;
  recipe_summary: string | null;
  prevention_tips: string | null;
};

function isMessageLanguage(value: unknown): value is MessageLanguage {
  return typeof value === 'string' && (MESSAGE_LANGUAGES as readonly string[]).includes(value);
}

/**
 * The language of the preview's messages: the store's saved message language,
 * else the language the drafts came out in (they follow the product
 * descriptions), else English. The workers' own fallback is Turkish, which
 * would greet an English store in Turkish before it saved any setting.
 */
export function previewLanguage(savedLanguage: unknown, sampleText: string): MessageLanguage {
  if (isMessageLanguage(savedLanguage)) return savedLanguage;
  const detected = sampleText.trim() ? detectLanguage(sampleText) : 'en';
  return isMessageLanguage(detected) ? detected : 'en';
}

function toWelcomeInstruction(product: DraftedProduct): WelcomeInstruction {
  return {
    product_name: product.name,
    usage_instructions: product.usage_instructions,
    recipe_summary: product.recipe_summary,
  };
}

/** The message one product's buyer gets after delivery, as the workers build it. */
export function productMessage(language: MessageLanguage, product: DraftedProduct): string {
  return appendAiDisclosure(
    buildBuiltInWelcome(language, [toWelcomeInstruction(product)]),
    language
  );
}

async function loadSavedLanguage(merchantId: string): Promise<unknown> {
  const { data } = await getSupabaseServiceClient()
    .from('merchants')
    .select('persona_settings')
    .eq('id', merchantId)
    .maybeSingle();
  return (data?.persona_settings as { default_language?: unknown } | null)?.default_language;
}

/** The store's products with saved instructions, by Shopify product id (preview keys) or Recete id. */
async function loadInstructedProducts(
  merchantId: string,
  filter: { keys?: string[]; productIds?: string[] }
): Promise<DraftedProduct[]> {
  const serviceClient = getSupabaseServiceClient();
  let query = serviceClient
    .from('products')
    .select('id, name, external_id')
    .eq('merchant_id', merchantId);
  if (filter.keys) {
    if (filter.keys.length === 0) return [];
    query = query.in('external_id', filter.keys);
  }
  if (filter.productIds) {
    if (filter.productIds.length === 0) return [];
    query = query.in('id', filter.productIds);
  }
  const { data: products, error } = await query;
  if (error) throw new Error(`preview products lookup failed: ${error.message}`);
  const rows = (products || []) as Array<{ id: string; name: string; external_id: string | null }>;
  if (rows.length === 0) return [];

  const { data: instructions, error: instructionError } = await serviceClient
    .from('product_instructions')
    .select('product_id, usage_instructions, recipe_summary, prevention_tips')
    .eq('merchant_id', merchantId)
    .in(
      'product_id',
      rows.map((row) => row.id)
    );
  if (instructionError)
    throw new Error(`preview instructions lookup failed: ${instructionError.message}`);
  const byProduct = new Map((instructions || []).map((row: any) => [String(row.product_id), row]));

  const order = filter.keys ?? filter.productIds ?? [];
  return rows
    .map((row) => {
      const instruction = byProduct.get(row.id);
      const usage = String(instruction?.usage_instructions || '').trim();
      if (!usage) return null;
      return {
        productId: row.id,
        key: row.external_id || row.id,
        name: row.name,
        usage_instructions: usage,
        recipe_summary: instruction?.recipe_summary ?? null,
        prevention_tips: instruction?.prevention_tips ?? null,
      } satisfies DraftedProduct;
    })
    .filter((row): row is DraftedProduct => row !== null)
    .sort((a, b) => {
      const ia = order.indexOf(filter.keys ? a.key : a.productId);
      const ib = order.indexOf(filter.keys ? b.key : b.productId);
      return ia - ib;
    });
}

async function ownerTestMessagesSentSince(merchantId: string, sinceIso: string): Promise<number> {
  const { count, error } = await getSupabaseServiceClient()
    .from('whatsapp_outbound_events')
    .select('id', { count: 'exact', head: true })
    .eq('merchant_id', merchantId)
    .eq('message_kind', OWNER_TEST_MESSAGE_KIND)
    .neq('status', 'failed')
    .gte('requested_at', sinceIso);
  if (error) throw new Error(`owner test message count failed: ${error.message}`);
  return count || 0;
}

function presentUsage(usage: PreviewUsage) {
  return {
    draftsUsed: usage.draftsUsed,
    draftsLimit: usage.draftsLimit,
    draftsLeft: Math.max(0, usage.draftsLimit - usage.draftsUsed),
    questionsUsed: usage.questionsUsed,
    questionsLimit: usage.questionsLimit,
    questionsLeft: Math.max(0, usage.questionsLimit - usage.questionsUsed),
  };
}

function limitReached(c: any, usage: PreviewUsage) {
  return c.json(
    { error: 'PreviewLimitReached', message: PREVIEW_LIMIT_MESSAGE, usage: presentUsage(usage) },
    402
  );
}

const dayAgoIso = () => new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

/**
 * GET /api/preview
 * Also records preview_viewed: the Shopify app calls it when the preview
 * card is on screen.
 */
preview.get('/', async (c) => {
  const merchantId = c.get('merchantId') as string;
  try {
    const usage = await getPreviewUsage(merchantId);
    const drafts = await loadInstructedProducts(merchantId, { keys: usage.draftKeys });
    const language = previewLanguage(
      await loadSavedLanguage(merchantId),
      drafts.map((d) => d.usage_instructions).join(' ')
    );
    const testMessagesSent = await ownerTestMessagesSentSince(merchantId, dayAgoIso()).catch(
      () => 0
    );
    void recordFunnelEvent(merchantId, 'preview_viewed');
    return c.json({
      usage: presentUsage(usage),
      draftKeys: usage.draftKeys,
      language,
      drafts: drafts.map((draft) => ({ ...draft, message: productMessage(language, draft) })),
      welcome:
        drafts.length > 0
          ? appendAiDisclosure(
              buildBuiltInWelcome(language, drafts.map(toWelcomeInstruction)),
              language
            )
          : null,
      testMessages: { sentToday: testMessagesSent, perDay: OWNER_TEST_MESSAGES_PER_DAY },
    });
  } catch (error) {
    logger.error({ error, merchantId }, 'Preview state failed');
    return c.json({ error: 'Could not load the preview right now.' }, 500);
  }
});

const draftsSchema = z.object({
  products: z
    .array(
      z.object({
        key: z.string().min(1).max(100),
        title: z.string().min(1).max(300),
        description: z.string().max(20000).optional(),
        productType: z.string().max(200).optional(),
        vendor: z.string().max(200).optional(),
      })
    )
    .min(1)
    .max(PREVIEW_LIMITS.drafts),
});

/**
 * POST /api/preview/drafts
 * Stateless like /api/products/instructions/draft: the Shopify app saves the
 * drafts as the products' instructions (the regular save path), so they are
 * the store's instructions once it picks a plan.
 */
preview.post('/drafts', validateBody(draftsSchema), async (c) => {
  const merchantId = c.get('merchantId') as string;
  const { products } = c.get('validatedBody') as z.infer<typeof draftsSchema>;
  try {
    const before = await getPreviewUsage(merchantId);
    // A product drafted here before is not drafted (and paid for) twice.
    const fresh = products.filter((p) => !before.draftKeys.includes(p.key));
    if (fresh.length === 0) {
      return c.json({ drafts: [], usage: presentUsage(before) });
    }
    const granted = await consumePreviewAllowance(merchantId, 'drafts', fresh.length);
    if (granted === 0) return limitReached(c, before);

    const batch = fresh.slice(0, granted);
    let drafts;
    try {
      drafts = await draftProductInstructions(merchantId, batch);
    } catch (error) {
      await releasePreviewAllowance(merchantId, 'drafts', granted);
      throw error;
    }
    // Products the model returned nothing for are not counted.
    if (drafts.length < granted) {
      await releasePreviewAllowance(merchantId, 'drafts', granted - drafts.length);
    }
    await addPreviewDraftKeys(
      merchantId,
      drafts.map((draft) => draft.key)
    );
    return c.json({ drafts, usage: presentUsage(await getPreviewUsage(merchantId)) });
  } catch (error) {
    logger.error({ error, merchantId }, 'Preview drafts failed');
    return c.json({ error: 'Could not write the preview right now. Try again.' }, 502);
  }
});

const answerSchema = z.object({
  question: z.string().trim().min(1).max(500),
  product_id: z.string().uuid(),
});

/** POST /api/preview/answer */
preview.post('/answer', validateBody(answerSchema), async (c) => {
  const merchantId = c.get('merchantId') as string;
  const { question, product_id: productId } = c.get('validatedBody') as z.infer<
    typeof answerSchema
  >;
  try {
    const [product] = await loadInstructedProducts(merchantId, { productIds: [productId] });
    if (!product) {
      return c.json({ error: 'That product has no instructions yet.' }, 404);
    }
    const granted = await consumePreviewAllowance(merchantId, 'questions', 1);
    if (granted === 0) return limitReached(c, await getPreviewUsage(merchantId));

    let result;
    try {
      const serviceClient = getSupabaseServiceClient();
      const { data: merchant } = await serviceClient
        .from('merchants')
        .select('name, persona_settings')
        .eq('id', merchantId)
        .maybeSingle();
      result = await generateGroundedProductAnswer({
        merchantId,
        question,
        userLang: detectLanguage(question),
        channel: 'api',
        intent: 'question',
        merchantName: merchant?.name || 'Store',
        persona: (merchant?.persona_settings as any) || {},
        botInfo: await getMerchantBotInfo(merchantId),
        productIds: [productId],
        instructionScope: 'facts_products',
        topK: 8,
        similarityThreshold: DENSE_SIMILARITY_FLOOR,
      });
    } catch (error) {
      await releasePreviewAllowance(merchantId, 'questions', 1);
      throw error;
    }
    void recordFunnelEvent(merchantId, 'preview_question_asked');
    return c.json({
      answer: result.answer,
      usage: presentUsage(await getPreviewUsage(merchantId)),
    });
  } catch (error) {
    logger.error({ error, merchantId }, 'Preview answer failed');
    return c.json({ error: 'Could not answer right now. Try again.' }, 502);
  }
});

const testMessageSchema = z.object({
  product_id: z.string().uuid().optional(),
});

/** The test message: a label for the owner, then the customer's message. */
export function ownerTestMessageText(customerMessage: string): string {
  return `Recete test message. This is what a customer receives after delivery:\n\n${customerMessage}`;
}

/**
 * POST /api/preview/test-message
 * To the store's own linked number, so no customer consent is involved. Sent
 * as typed by a person: not paced, not counted against the line's daily cap
 * for customers, and never billed as an AI chat (outbox kind owner_test).
 */
preview.post('/test-message', validateBody(testMessageSchema), async (c) => {
  const merchantId = c.get('merchantId') as string;
  const { product_id: productId } = c.get('validatedBody') as z.infer<typeof testMessageSchema>;
  try {
    const connection = await getWhatsAppConnection(merchantId);
    if (!connection || connection.status !== 'connected' || !connection.phone_e164) {
      return c.json({ error: 'Link your WhatsApp number first.' }, 409);
    }

    const sentToday = await ownerTestMessagesSentSince(merchantId, dayAgoIso());
    if (sentToday >= OWNER_TEST_MESSAGES_PER_DAY) {
      return c.json(
        {
          error: 'TestMessageLimit',
          message: `You can send ${OWNER_TEST_MESSAGES_PER_DAY} test messages a day. Try again tomorrow.`,
        },
        429
      );
    }

    let product: DraftedProduct | undefined;
    if (productId) {
      [product] = await loadInstructedProducts(merchantId, { productIds: [productId] });
    }
    if (!product) {
      // The most recently edited product with instructions.
      const { data: latest } = await getSupabaseServiceClient()
        .from('product_instructions')
        .select('product_id')
        .eq('merchant_id', merchantId)
        .not('usage_instructions', 'is', null)
        .order('updated_at', { ascending: false })
        .limit(1);
      const latestId = latest?.[0]?.product_id ? String(latest[0].product_id) : null;
      if (latestId)
        [product] = await loadInstructedProducts(merchantId, { productIds: [latestId] });
    }

    const language = previewLanguage(
      await loadSavedLanguage(merchantId),
      product?.usage_instructions || ''
    );
    const customerMessage = product
      ? productMessage(language, product)
      : appendAiDisclosure(buildBuiltInWelcome(language, []), language);

    const result = await sendTrackedWhatsAppMessage({
      merchantId,
      to: connection.phone_e164,
      text: ownerTestMessageText(customerMessage),
      messageKind: OWNER_TEST_MESSAGE_KIND,
      typedByPerson: true,
      credentials: {
        provider: WHATSAPP_PROVIDER,
        merchantId,
        phoneNumberDisplay: connection.phone_e164,
      },
    });
    if (!result.success) {
      logger.warn({ merchantId, error: result.error }, 'Owner test message failed');
      return c.json(
        {
          error:
            'WhatsApp did not take the message. Check that your number is still linked and try again.',
        },
        502
      );
    }

    void recordFunnelEvent(merchantId, 'test_message_sent');
    return c.json({
      ok: true,
      productName: product?.name ?? null,
      sentToday: sentToday + 1,
      perDay: OWNER_TEST_MESSAGES_PER_DAY,
    });
  } catch (error) {
    logger.error({ error, merchantId }, 'Owner test message failed');
    return c.json({ error: 'Could not send the test message right now. Try again.' }, 500);
  }
});

export default preview;
