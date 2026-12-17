import { logger } from '@recete/shared';
import { getOpenAIClient } from '../openaiClient.js';
import { getDefaultLlmModel } from '../runtimeModelSettings.js';
import { normalizeWhitespace } from './utils.js';
import { trackAiUsageEvent } from '../aiUsageEvents.js';
import type { ProductI18nSnapshot } from './types.js';

function stripFences(text: string): string {
  return text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
}

export class TranslationService {
  async translateProductSnapshot(
    snapshot: ProductI18nSnapshot,
    sourceLang: string,
    targetLang: string,
    usageContext?: { merchantId?: string; productId?: string; feature?: string }
  ): Promise<ProductI18nSnapshot> {
    if (sourceLang === targetLang) return snapshot;

    const openai = getOpenAIClient();

    const system = [
      'You translate e-commerce product content into a target language and return strict JSON only.',
      'Do not translate brand names, SKU, model numbers, measurements (cm/mm/kg/ml), numbers, URLs, emails, or code blocks.',
      'Preserve HTML tags in description_html and translate only text nodes.',
      'Keep markers such as [SECTION:INGREDIENTS] and [LANG:en] exactly as they are; they are not text.',
      'Do not translate INCI ingredient names (for example Aqua, Glycerin, Niacinamide, Sodium Hyaluronate); they are an international standard.',
      'In specs_json, preserve keys; translate values only.',
      'Return exactly this JSON shape: {"title":"","description_html":"","specs_json":{},"faq_json":[]}',
    ].join(' ');

    const userPayload = {
      source_lang: sourceLang,
      target_lang: targetLang,
      snapshot,
    };

    const model = await getDefaultLlmModel();
    const payloadText = JSON.stringify(userPayload);
    // A fixed 1800-token cap cut long products off mid-JSON (one product's
    // output stopped at 4.6k characters), and the whole language then fell back
    // to the untranslated source. Size the budget to the input (translations
    // run about as long as the source; ~3 chars per token, plus headroom) and
    // retry once with the maximum if the model still stops on length.
    const sizedBudget = Math.min(8000, Math.max(1800, Math.ceil(payloadText.length / 3 * 1.4)));
    const requestTranslation = (maxTokens: number) => openai.chat.completions.create({
      model,
      temperature: 0,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: payloadText },
      ],
    });
    let resp = await requestTranslation(sizedBudget);
    if (resp.choices[0]?.finish_reason === 'length' && sizedBudget < 8000) {
      logger.warn({ sourceLang, targetLang, sizedBudget }, 'Translation hit the token limit; retrying with a larger budget');
      resp = await requestTranslation(8000);
    }

    const raw = resp.choices[0]?.message?.content?.trim() || '';
    if (usageContext?.merchantId) {
      void trackAiUsageEvent({
        merchantId: usageContext.merchantId,
        feature: usageContext.feature || 'multi_lang_translate_product_snapshot',
        model,
        requestKind: 'translation',
        promptTokens: (resp as any).usage?.prompt_tokens || 0,
        completionTokens: (resp as any).usage?.completion_tokens || 0,
        totalTokens: (resp as any).usage?.total_tokens || 0,
        metadata: {
          sourceLang,
          targetLang,
          productId: usageContext.productId || null,
        },
      });
    }
    let parsed: any;
    try {
      parsed = JSON.parse(stripFences(raw));
    } catch (parseError) {
      logger.warn(
        { sourceLang, targetLang, rawLength: raw.length, finishReason: resp.choices[0]?.finish_reason },
        'Translation returned non-JSON output',
      );
      // Throw rather than return the source snapshot: the caller stored that
      // under the current source hash, so the untranslated text sat in the
      // target language as "done" and was never retried until the product
      // changed. Throwing keeps the previous translation (if any) and the next
      // sync tries again; retrieval meanwhile falls back to the source language.
      throw new Error(`Translation ${sourceLang}->${targetLang} returned invalid JSON`);
    }

    return {
      title: typeof parsed.title === 'string' ? parsed.title : snapshot.title,
      description_html: typeof parsed.description_html === 'string' ? parsed.description_html : snapshot.description_html,
      specs_json: parsed.specs_json && typeof parsed.specs_json === 'object' ? parsed.specs_json : snapshot.specs_json,
      faq_json: Array.isArray(parsed.faq_json) ? parsed.faq_json : snapshot.faq_json,
    };
  }

  async translateText(
    text: string,
    sourceLang: string,
    targetLang: string,
    usageContext?: { merchantId?: string; feature?: string; metadata?: Record<string, unknown> }
  ): Promise<string> {
    if (!text.trim() || sourceLang === targetLang) return text;
    const openai = getOpenAIClient();
    const model = await getDefaultLlmModel();
    const resp = await openai.chat.completions.create({
      model,
      temperature: 0,
      max_tokens: 700,
      messages: [
        {
          role: 'system',
          content: 'Translate the text to the target language. Preserve product names, SKUs, codes, measurements, URLs, and numbers. Return plain text only.',
        },
        {
          role: 'user',
          content: JSON.stringify({ source_lang: sourceLang, target_lang: targetLang, text: normalizeWhitespace(text) }),
        },
      ],
    });
    if (usageContext?.merchantId) {
      void trackAiUsageEvent({
        merchantId: usageContext.merchantId,
        feature: usageContext.feature || 'multi_lang_translate_text',
        model,
        requestKind: 'translation',
        promptTokens: (resp as any).usage?.prompt_tokens || 0,
        completionTokens: (resp as any).usage?.completion_tokens || 0,
        totalTokens: (resp as any).usage?.total_tokens || 0,
        metadata: {
          sourceLang,
          targetLang,
          ...(usageContext.metadata || {}),
        },
      });
    }
    return (resp.choices[0]?.message?.content || text).trim();
  }
}
