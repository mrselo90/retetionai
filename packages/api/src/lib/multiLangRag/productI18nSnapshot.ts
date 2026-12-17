import type { ProductI18nSnapshot } from './types.js';

export function buildProductI18nSourceSnapshot(product: any): ProductI18nSnapshot {
  // The merchant's instructions go into specs_json only. They used to be
  // appended to the description as well, so every instruction was indexed
  // twice and the duplicates crowded the 3-5 result slots.
  const descriptionParts = [product.enriched_text, product.raw_text]
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .map(String);
  const instructions = product?.product_instructions ?? {};
  return {
    title: product.name || 'Product',
    description_html: descriptionParts.join('\n\n'),
    specs_json: {
      ...((product.multilang_specs_json && typeof product.multilang_specs_json === 'object') ? product.multilang_specs_json : {}),
      ...(instructions.usage_instructions ? { usage_instructions: instructions.usage_instructions } : {}),
      ...(instructions.recipe_summary ? { usage_recipe_summary: instructions.recipe_summary } : {}),
      ...(instructions.prevention_tips ? { prevention_tips: instructions.prevention_tips } : {}),
    },
    faq_json: Array.isArray(product.multilang_faq_json) ? product.multilang_faq_json : [],
  };
}
