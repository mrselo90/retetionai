import crypto from 'node:crypto';
import { getSupabaseServiceClient, logger } from '@recete/shared';
import { chunkText, generateEmbeddingsBatch, type TextChunk } from '../embeddings.js';
import { ProductI18nService } from './productI18nService.js';
import { EmbeddingService } from './embeddingService.js';
import { ShopSettingsService } from './shopSettingsService.js';
import { getMultiLangRagFlags } from './config.js';
import { buildProductI18nSourceSnapshot } from './productI18nSnapshot.js';
import { buildEmbeddingDocument, detectSourceLanguageFromText, normalizeLangCode, stableStringify, stripHtmlToText } from './utils.js';

type ChunkDoc = {
  lang: string;
  sectionType: string;
  sourceKind: string;
  sourceRef: Record<string, unknown>;
  text: string;
};

function chunkSection(doc: ChunkDoc, maxChunkSize = 1000, overlap = 150): Array<ChunkDoc & { chunk: TextChunk }> {
  return chunkText(doc.text, maxChunkSize, overlap).map((chunk) => ({ ...doc, chunk }));
}

/**
 * Split a flattened description on its [SECTION:NAME] markers. Text before the
 * first marker (or a description without markers) is "general". Empty sections
 * are dropped; a repeated section name keeps both parts.
 */
export function splitDescriptionSections(description: string): Array<{ sectionType: string; text: string }> {
  const text = String(description || '').trim();
  if (!text) return [];
  const marker = /\[SECTION:([A-Z_]+)\]/gi;
  const parts: Array<{ sectionType: string; text: string }> = [];
  let current = 'general';
  let last = 0;
  for (const m of text.matchAll(marker)) {
    const body = text.slice(last, m.index).trim();
    if (body) parts.push({ sectionType: current, text: body });
    current = m[1]!.toLowerCase();
    last = (m.index ?? 0) + m[0].length;
  }
  const tail = text.slice(last).trim();
  if (tail) parts.push({ sectionType: current, text: tail });
  return parts;
}

export function buildSectionedChunkDocs(row: {
  product_id: string;
  lang: string;
  title?: string | null;
  description_html?: string | null;
  specs_json?: Record<string, any> | null;
  faq_json?: any[] | null;
}): ChunkDoc[] {
  const lang = normalizeLangCode(row.lang);
  const docs: ChunkDoc[] = [];
  const title = String(row.title || 'Product').trim();
  const description = stripHtmlToText(row.description_html || '');
  const specs = row.specs_json && typeof row.specs_json === 'object' ? row.specs_json : {};
  const faqs = Array.isArray(row.faq_json) ? row.faq_json : [];

  if (title) {
    docs.push({
      lang,
      sectionType: 'identity',
      sourceKind: 'product_i18n.title',
      sourceRef: { field: 'title' },
      text: `[LANG:${lang}]\n[SECTION:IDENTITY]\nTitle: ${title}`,
    });
  }

  // Enrichment writes "[SECTION:INGREDIENTS] ..." blocks. stripHtmlToText
  // flattens whitespace, so the markers end up mid-line; split on the markers
  // themselves, or every block lands in one "general" doc and the section
  // boosts (ingredients, usage, warnings) never fire.
  for (const part of splitDescriptionSections(description)) {
    docs.push({
      lang,
      sectionType: part.sectionType,
      sourceKind: 'product_i18n.description_html',
      sourceRef: { field: 'description_html', section: part.sectionType },
      text: `[LANG:${lang}]\n[SECTION:${part.sectionType.toUpperCase()}]\n${part.text}`,
    });
  }

  const usageLines: string[] = [];
  const warningLines: string[] = [];
  const specLines: string[] = [];

  for (const [key, value] of Object.entries(specs)) {
    if (value == null) continue;
    const rendered = Array.isArray(value)
      ? value.map(String).join(', ')
      : typeof value === 'object'
        ? stableStringify(value)
        : String(value);
    const lower = key.toLowerCase();
    if (lower.includes('usage')) {
      usageLines.push(`${key}: ${rendered}`);
    } else if (lower.includes('warning') || lower.includes('prevent')) {
      warningLines.push(`${key}: ${rendered}`);
    } else {
      specLines.push(`${key}: ${rendered}`);
    }
  }

  if (usageLines.length > 0) {
    docs.push({
      lang,
      sectionType: 'usage',
      sourceKind: 'product_i18n.specs_json',
      sourceRef: { field: 'specs_json', keys: usageLines.map((line) => line.split(':')[0]) },
      text: `[LANG:${lang}]\n[SECTION:USAGE]\n${usageLines.join('\n')}`,
    });
  }

  if (warningLines.length > 0) {
    docs.push({
      lang,
      sectionType: 'warnings',
      sourceKind: 'product_i18n.specs_json',
      sourceRef: { field: 'specs_json', keys: warningLines.map((line) => line.split(':')[0]) },
      text: `[LANG:${lang}]\n[SECTION:WARNINGS]\n${warningLines.join('\n')}`,
    });
  }

  if (specLines.length > 0) {
    docs.push({
      lang,
      sectionType: 'specs',
      sourceKind: 'product_i18n.specs_json',
      sourceRef: { field: 'specs_json', keys: specLines.map((line) => line.split(':')[0]) },
      text: `[LANG:${lang}]\n[SECTION:SPECS]\n${specLines.join('\n')}`,
    });
  }

  for (let i = 0; i < faqs.length; i++) {
    const faq = faqs[i];
    const q = typeof faq?.question === 'string' ? faq.question.trim() : '';
    const a = typeof faq?.answer === 'string' ? faq.answer.trim() : '';
    if (!q && !a) continue;
    docs.push({
      lang,
      sectionType: 'faq',
      sourceKind: 'product_i18n.faq_json',
      sourceRef: { field: 'faq_json', index: i },
      text: `[LANG:${lang}]\n[SECTION:FAQ]\nQ: ${q}\nA: ${a}`.trim(),
    });
  }

  // Contextual chunks: every section names its product. A usage chunk used to
  // read only "usage_instructions: ...", so "how do I use the niacinamide
  // serum?" could not tell it apart from another product's usage chunk, and
  // lookalike products (serum vs toner of the same line) were matched on the
  // generic description instead. The header goes after the markers so section
  // parsing is unchanged.
  const productLine = `Product: ${title}`;
  for (const doc of docs) {
    if (doc.sectionType === 'identity') continue;
    doc.text = doc.text.replace(/^((?:\[[A-Z]+:[^\]]*\]\n)+)/, `$1${productLine}\n`);
  }

  return docs.filter((doc) => doc.text.trim().length > 0);
}

export class MultiLangChunkShadowWriteService {
  constructor(
    private settingsService = new ShopSettingsService(),
    private i18nService = new ProductI18nService(),
    private embeddingService = new EmbeddingService(),
  ) {}

  async syncProduct(shopId: string, productId: string): Promise<void> {
    const flags = getMultiLangRagFlags();
    if (!flags.chunkShadowWrite) return;

    const svc = getSupabaseServiceClient();
    const { data: product, error } = await svc
      .from('products')
      .select('id, merchant_id, name, url, raw_text, enriched_text')
      .eq('id', productId)
      .eq('merchant_id', shopId)
      .single();
    if (error || !product) {
      logger.warn({ error, shopId, productId }, 'Multi-lang chunk shadow write skipped: product not found');
      return;
    }

    const { data: productInstruction } = await svc
      .from('product_instructions')
      .select('usage_instructions, recipe_summary, prevention_tips')
      .eq('merchant_id', shopId)
      .eq('product_id', productId)
      .maybeSingle();

    const sourceSnapshot = buildProductI18nSourceSnapshot({ ...product, product_instructions: productInstruction || null });
    const sourceText = buildEmbeddingDocument(sourceSnapshot);
    if (!sourceText) {
      logger.info({ shopId, productId }, 'Multi-lang chunk shadow write skipped: no source content after snapshot build');
      return;
    }

    const settings = await this.settingsService.getOrCreate(shopId, sourceText);
    const detectedSourceLang = detectSourceLanguageFromText(sourceText, settings.default_source_lang);
    const serviceLangs = [...new Set((settings.enabled_langs || []).map(normalizeLangCode).filter(Boolean))];
    await this.i18nService.upsertTranslations({
      shopId,
      productId,
      sourceSnapshot,
      sourceLang: detectedSourceLang,
      enabledLangs: serviceLangs,
    });

    const langs = [...new Set([
      detectedSourceLang,
      ...serviceLangs,
    ])];

    const embeddingModel = await this.embeddingService.getModel();

    // Build every language's records BEFORE touching the index.
    //
    // This used to delete all of the product's chunks first and then embed and
    // insert one language at a time, throwing on the first failure. A mid-loop
    // failure therefore left the product indexed in some languages and missing
    // in others, and the window between the delete and the first insert was a
    // period where the product had no retrievable knowledge at all. Embedding
    // is the slow, failure-prone part, so it now happens while the previous
    // index is still intact.
    const allRecords: Record<string, unknown>[] = [];
    for (const lang of langs) {
      const row = await this.i18nService.getProductI18n(shopId, productId, lang);
      if (!row) continue;

      const docs = buildSectionedChunkDocs(row as any);
      const chunked = docs.flatMap((doc) => chunkSection(doc));
      if (chunked.length === 0) continue;

      const embeddings = await generateEmbeddingsBatch(chunked.map((item) => item.chunk));
      for (const [index, item] of chunked.entries()) {
        allRecords.push({
          shop_id: shopId,
          product_id: productId,
          lang,
          language_code: lang,
          embedding_model: embeddingModel,
          chunk_text: item.chunk.text,
          embedding: JSON.stringify(embeddings[index].embedding),
          chunk_index: index,
          chunk_type: item.sectionType,
          section_type: item.sectionType,
          source_type: item.sourceKind,
          source_kind: item.sourceKind,
          source_ref: item.sourceRef,
          content_hash: crypto.createHash('sha256').update(item.chunk.text).digest('hex'),
          content_version: 1,
          indexed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
      }
    }

    // Exact duplicates (the same text reached the snapshot twice, e.g. a
    // sentence in both the enriched and the raw page text) used to be stored
    // twice and took two of the 3-5 result slots. Keep the first per language.
    const seenHashes = new Set<string>();
    const deduped = allRecords.filter((record) => {
      const key = `${record.lang}:${record.content_hash}`;
      if (seenHashes.has(key)) return false;
      seenHashes.add(key);
      return true;
    });
    allRecords.length = 0;
    allRecords.push(...deduped);

    // Nothing to write means nothing to replace. Deleting here would have
    // wiped a product's existing chunks and left it unindexed.
    if (allRecords.length === 0) {
      logger.warn(
        { shopId, productId, langs },
        'Shadow chunk sync produced no records; leaving existing index untouched',
      );
      return;
    }

    // Insert the new chunks first and only then remove the old ones, by id.
    // This used to delete first: an insert that failed (an OpenAI hiccup was
    // already past, but a payload or DB error was not) left the product with no
    // chunks at all until someone re-saved it.
    const { data: previousRows, error: previousError } = await svc
      .from('knowledge_chunks_i18n')
      .select('id')
      .eq('shop_id', shopId)
      .eq('product_id', productId)
      .eq('embedding_model', embeddingModel);
    if (previousError) {
      throw new Error(`knowledge_chunks_i18n lookup failed: ${previousError.message}`);
    }

    const { error: insertError } = await svc.from('knowledge_chunks_i18n').insert(allRecords);
    if (insertError) {
      throw new Error(`knowledge_chunks_i18n insert failed: ${insertError.message}`);
    }

    const previousIds = (previousRows ?? []).map((row: { id: string }) => row.id);
    if (previousIds.length > 0) {
      const { error: deleteError } = await svc.from('knowledge_chunks_i18n').delete().in('id', previousIds);
      if (deleteError) {
        // The new chunks are in; stale duplicates are a smaller problem than an
        // empty product, and the next sync removes them.
        logger.error({ shopId, productId, deleteError: deleteError.message }, 'Old i18n chunks not removed after re-index');
      }
    }

    logger.info(
      {
        shopId,
        productId,
        detectedSourceLang,
        langs,
        embeddingModel,
      },
      'Multi-lang chunk shadow write sync completed',
    );
  }
}
