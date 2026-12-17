import { getOpenAIClient } from '../openaiClient.js';
import { logger } from '@recete/shared';
import { getDefaultLlmModel } from '../runtimeModelSettings.js';
import { trackAiUsageEvent } from '../aiUsageEvents.js';

/**
 * Drafts the post-delivery customer guidance for products from what the store
 * already wrote about them (title, description, type).
 *
 * Writing guidance for every product by hand was the step merchants stalled on:
 * a store opens the app with a dozen or more products all marked "Needs setup".
 * A draft the merchant can accept or edit turns that into a review.
 */

export interface InstructionDraftInput {
  /** Caller's key for matching the answer back (e.g. the Shopify product id). */
  key: string;
  title: string;
  description?: string;
  productType?: string;
  vendor?: string;
}

export interface InstructionDraft {
  key: string;
  usage_instructions: string;
  prevention_tips: string;
  recipe_summary: string;
}

export const MAX_DRAFTS_PER_REQUEST = 10;
const MAX_DESCRIPTION_CHARS = 2500;

const SYSTEM_PROMPT = `You write short post-purchase guidance that a store's WhatsApp assistant sends to customers after delivery.

For each product, return:
- usage_instructions: 2-4 short sentences on how to start using, set up, or apply the product, and how to care for it. Plain text, no bullet symbols, no markdown.
- prevention_tips: 1-2 short sentences on what to avoid or safety notes. Empty string if nothing relevant.
- recipe_summary: one sentence of at most 20 words that tells this product apart from similar ones in the same store: what it is plus its most specific use or care point (for example who or what it suits, or the one step that matters most for it). Customers see it as the product's line in a welcome message that lists several products, so two products of the same kind must not get the same sentence. It follows the product name there, so do not repeat the name and do not open with generic phrases such as "Before using", "This product" or "Make sure"; start with what sets it apart (for example "Stiff all-mountain board for carving on groomed runs."). What sets it apart must come from the title, type or description: never invent a use, skill level, terrain, skin type or other trait to make it sound different. When they give nothing specific, say plainly what it is (for example "Snowboard from the Collection line.").

Rules:
- Use only what the title, type and description support. When the description gives directions (how much, when, how often, how to store, what to avoid), use those and add nothing of your own: no extra storage, timing, frequency or care advice it does not state. Only when the description gives no directions at all may you add brief common-sense handling for that kind of product. Never invent specifications, ingredients, dosages, sizes or warranty terms.
- Keep every warning the description states (for example sun protection, areas to avoid, products not to combine, who should not use it) in prevention_tips; do not drop any to save space.
- No medical, legal or safety-critical instructions beyond general care. For gift cards and other non-physical items, explain how to redeem or use them.
- Write in the same language as the product description; if there is no description, use English.
- Return JSON: {"drafts":[{"key": "...", "usage_instructions": "...", "prevention_tips": "...", "recipe_summary": "..."}]} with one entry per input product, same keys.`;

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function clean(value: unknown, max = 1200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export async function draftProductInstructions(
  merchantId: string,
  products: InstructionDraftInput[]
): Promise<InstructionDraft[]> {
  const batch = products.slice(0, MAX_DRAFTS_PER_REQUEST).map((p) => ({
    key: String(p.key),
    title: p.title.trim().slice(0, 200),
    type: (p.productType || '').trim().slice(0, 100) || undefined,
    vendor: (p.vendor || '').trim().slice(0, 100) || undefined,
    description: stripHtml(p.description || '').slice(0, MAX_DESCRIPTION_CHARS) || undefined,
  }));
  if (batch.length === 0) return [];

  const model = await getDefaultLlmModel();
  const completion = await getOpenAIClient().chat.completions.create({
    model,
    temperature: 0.3,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify({ products: batch }) },
    ],
  });

  void trackAiUsageEvent({
    merchantId,
    feature: 'product_instruction_draft',
    model,
    requestKind: 'chat_completion',
    promptTokens: completion.usage?.prompt_tokens || 0,
    completionTokens: completion.usage?.completion_tokens || 0,
    totalTokens: completion.usage?.total_tokens || 0,
    metadata: { products: batch.length },
  }).catch(() => {});

  let parsed: { drafts?: unknown } = {};
  try {
    parsed = JSON.parse(completion.choices[0]?.message?.content || '{}');
  } catch (error) {
    logger.warn({ error, merchantId }, 'Instruction draft: model returned invalid JSON');
    return [];
  }

  const wanted = new Set(batch.map((p) => p.key));
  const drafts: InstructionDraft[] = [];
  for (const item of Array.isArray(parsed.drafts) ? parsed.drafts : []) {
    const key = String((item as { key?: unknown })?.key ?? '');
    const usage = clean((item as { usage_instructions?: unknown }).usage_instructions);
    if (!wanted.has(key) || !usage) continue;
    wanted.delete(key);
    drafts.push({
      key,
      usage_instructions: usage,
      prevention_tips: clean((item as { prevention_tips?: unknown }).prevention_tips, 600),
      recipe_summary: clean((item as { recipe_summary?: unknown }).recipe_summary, 300),
    });
  }
  return drafts;
}
