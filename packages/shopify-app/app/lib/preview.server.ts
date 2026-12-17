/**
 * The home page's pre-plan preview: draft the post-delivery message for a few
 * of the store's own products, and answer test questions about them.
 *
 * The API meters every call (routes/preview.ts, migration 056). Drafts are
 * saved here through the regular product save (persistProductSetup), so they
 * are the store's instructions once it picks a plan, not thrown away.
 */
import {
  askPreviewQuestion,
  draftPreviewProducts,
  extractPlatformErrorMessage,
  fetchPreviewState,
  fetchShopifyCatalog,
  sendOwnerTestMessage,
  type PreviewState,
} from '../platform.server';
import { persistProductSetup } from './productSetup.server';
import {
  PREVIEW_PRODUCT_COUNT,
  PREVIEW_QUESTION_MAX,
  pickPreviewProducts,
  type PreviewActionResult,
} from './preview';

export type { PreviewActionResult };

/** Catalog products looked at to pick the preview's three. */
const CANDIDATES = 24;

function isLimitResponse(error: unknown): boolean {
  return error instanceof Response && error.status === 402;
}

export async function loadPreview(request: Request): Promise<PreviewState> {
  return fetchPreviewState(request);
}

/**
 * Drafts what is left of the preview's products and saves them. Returns the
 * preview as it stands afterwards. Already-drafted products are never redrafted.
 */
export async function generatePreview(
  request: Request,
  shopDomain: string
): Promise<PreviewActionResult> {
  const intent = 'previewGenerate';
  try {
    const before = await fetchPreviewState(request);
    const wanted = Math.min(before.usage.draftsLeft, PREVIEW_PRODUCT_COUNT - before.drafts.length);
    if (wanted <= 0) return { ok: true, intent, preview: before };

    const catalog = await fetchShopifyCatalog(request, { first: CANDIDATES });
    const picks = pickPreviewProducts(catalog.products || [], before.draftKeys, wanted);
    if (picks.length === 0) {
      return {
        ok: false,
        intent,
        preview: before,
        error:
          'Add a product in Shopify first. Recete writes the preview from your product descriptions.',
      };
    }

    const { drafts } = await draftPreviewProducts(
      request,
      picks.map((p) => ({
        key: p.id,
        title: p.title,
        description: p.descriptionHtml || undefined,
        productType: p.productType || undefined,
        vendor: p.vendor || undefined,
      }))
    );

    // One at a time: the save looks up existing products before creating one.
    let saveError: string | null = null;
    for (const draft of drafts) {
      const product = picks.find((p) => p.id === draft.key);
      if (!product) continue;
      const saved = await persistProductSetup({
        request,
        shopDomain,
        selectedProductId: product.id,
        title: product.title,
        handle: product.handle,
        externalId: product.id,
        descriptionHtml: product.descriptionHtml || '',
        usageInstructions: draft.usage_instructions,
        recipeSummary: draft.recipe_summary || '',
        preventionTips: draft.prevention_tips || '',
        videoUrl: '',
        existingProductId: '',
      }).catch(async (error: unknown) => ({
        ok: false as const,
        error: await extractPlatformErrorMessage(error, 'Could not save the draft.'),
      }));
      if (!saved.ok)
        saveError = 'error' in saved && saved.error ? saved.error : 'Could not save the draft.';
    }

    const preview = await fetchPreviewState(request);
    if (saveError && preview.drafts.length === 0) {
      return { ok: false, intent, preview, error: saveError };
    }
    return { ok: true, intent, preview };
  } catch (error) {
    if (isLimitResponse(error)) {
      return { ok: false, intent, limitReached: true, error: 'Pick a plan to keep going.' };
    }
    return {
      ok: false,
      intent,
      error: await extractPlatformErrorMessage(
        error,
        'Could not write the preview right now. Try again.'
      ),
    };
  }
}

export async function answerPreviewQuestion(
  request: Request,
  productId: string,
  rawQuestion: string
): Promise<PreviewActionResult> {
  const intent = 'previewAsk';
  const question = rawQuestion.trim().slice(0, PREVIEW_QUESTION_MAX);
  if (!question) return { ok: false, intent, error: 'Type a question first.' };
  if (!productId) return { ok: false, intent, error: 'Pick a product first.' };
  try {
    const { answer } = await askPreviewQuestion(request, productId, question);
    return {
      ok: true,
      intent,
      answer,
      question,
      productId,
      preview: await fetchPreviewState(request),
    };
  } catch (error) {
    if (isLimitResponse(error)) {
      return { ok: false, intent, limitReached: true, error: 'Pick a plan to keep going.' };
    }
    return {
      ok: false,
      intent,
      error: await extractPlatformErrorMessage(error, 'Could not answer right now. Try again.'),
    };
  }
}

export async function sendTestMessageToOwner(
  request: Request,
  productId?: string | null
): Promise<PreviewActionResult> {
  const intent = 'sendOwnerTest';
  try {
    const result = await sendOwnerTestMessage(request, productId);
    return {
      ok: true,
      intent,
      productName: result.productName,
      sentToday: result.sentToday,
      perDay: result.perDay,
    };
  } catch (error) {
    return {
      ok: false,
      intent,
      error: await extractPlatformErrorMessage(
        error,
        'Could not send the test message right now. Try again.'
      ),
    };
  }
}
