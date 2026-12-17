import crypto from 'node:crypto';
import { getSupabaseServiceClient, logger } from '@recete/shared';
import { getCache, setCache } from './cache.js';
import { generateEmbedding } from './embeddings.js';
import { type RAGResult } from './rag.js';
import { ShopSettingsService } from './multiLangRag/shopSettingsService.js';
import { TranslationService } from './multiLangRag/translationService.js';
import { normalizeLangCode } from './multiLangRag/utils.js';
import { getMultiLangRagFlags } from './multiLangRag/config.js';
import { getDefaultEmbeddingModel } from './runtimeModelSettings.js';
import { DENSE_SIMILARITY_FLOOR } from './ragRetrievalPolicy.js';

export interface UnifiedRetrievalInput {
  merchantId: string;
  question: string;
  userLang: string;
  productIds?: string[];
  topK?: number;
  similarityThreshold?: number;
  preferredSectionTypes?: string[];
  cacheKey?: string;
  cacheTtlSeconds?: number;
}

export interface UnifiedRetrievalOutput {
  query: string;
  results: RAGResult[];
  totalResults: number;
  executionTime: number;
  effectiveLanguage: string;
  usedFallback: boolean;
  fallbackLanguage: string | null;
  /** Retrieval telemetry — the question path was previously unobservable. */
  maxSimilarity: number;
  meanSimilarity: number;
  servedFrom: 'i18n' | 'legacy' | 'none';
}

function normalizeTextForMatch(value: string): string {
  return value
    .toLocaleLowerCase('tr-TR')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeForMatch(value: string): string[] {
  return normalizeTextForMatch(value)
    .split(' ')
    .map((part) => part.trim())
    .filter((part) => part.length >= 3);
}

function maxSimilarity(results: RAGResult[]): number {
  return results.reduce((max, row) => Math.max(max, Number(row.similarity || 0)), 0);
}

/**
 * With no product context, the best dense match must reach this to count as
 * evidence (unless the keyword search also matched). Eval: real no-context
 * questions score >= 0.5; an off-topic one peaked at 0.33.
 */
export const NO_CONTEXT_MIN_SIMILARITY = 0.4;

export function rerankResults(options: {
  question: string;
  results: RAGResult[];
  preferredSectionTypes?: string[];
  topK: number;
  /**
   * Normalised base score per chunkId, in [0,1]. Supplied when results come from
   * hybrid fusion, where cosine similarity is not a usable ordering signal —
   * lexical-only hits carry similarity 0, so ranking by similarity would silently
   * discard exactly the keyword matches fusion was added to surface.
   */
  baseScoreById?: Map<string, number>;
}): RAGResult[] {
  const { question, results, preferredSectionTypes, topK, baseScoreById } = options;
  const preferredSet = new Set((preferredSectionTypes || []).map((section) => section.toLowerCase()));
  const queryTokens = new Set(tokenizeForMatch(question));
  const perProductSeen = new Map<string, number>();

  const ranked = results
    .map((result) => {
      let score = baseScoreById
        ? (baseScoreById.get(result.chunkId) ?? 0)
        : Number(result.similarity || 0);
      const productTokens = tokenizeForMatch(result.productName || '');
      const overlapCount = productTokens.filter((token) => queryTokens.has(token)).length;

      if (preferredSet.size > 0 && result.sectionType && preferredSet.has(result.sectionType.toLowerCase())) {
        score += 0.08;
      }

      if (productTokens.length > 0 && overlapCount > 0) {
        score += Math.min(0.07, overlapCount * 0.03);
      }

      const priorCount = perProductSeen.get(result.productId) || 0;
      perProductSeen.set(result.productId, priorCount + 1);
      if (priorCount > 0) {
        score -= Math.min(0.04, priorCount * 0.02);
      }

      return {
        result,
        score,
      };
    })
    .sort((a, b) => b.score - a.score || Number(b.result.similarity || 0) - Number(a.result.similarity || 0))
    .map((entry) => entry.result);

  return ranked.slice(0, topK);
}

async function getQueryEmbedding(query: string): Promise<number[]> {
  // The cache key must include the embedding model. Without it, changing the
  // platform default served vectors from the old model against an index built
  // with the new one for up to an hour.
  const embeddingModel = await getDefaultEmbeddingModel().catch(() => 'unknown');
  const embedKey = crypto
    .createHash('sha256')
    .update(`${embeddingModel}\u0000${query}`)
    .digest('hex');
  const cachedEmbedding = await getCache<number[]>('rag_embed_v1', embedKey);
  if (cachedEmbedding) {
    return cachedEmbedding;
  }

  const embeddingResult = await generateEmbedding(query);
  void setCache('rag_embed_v1', embedKey, embeddingResult.embedding, 3600);
  return embeddingResult.embedding;
}

function meanSimilarity(results: RAGResult[]): number {
  if (results.length === 0) return 0;
  const total = results.reduce((sum, row) => sum + Number(row.similarity || 0), 0);
  return Number((total / results.length).toFixed(4));
}

/**
 * Everything retrieval needs from the outside world. Production uses Supabase
 * and OpenAI; the retrieval eval (packages/api/evals/retrieval) runs the same
 * code against a local Postgres with the real SQL functions.
 */
export interface RetrievalBackend {
  embed(query: string): Promise<number[]>;
  rpc(name: string, params: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }>;
  productPresentation(merchantId: string, productIds: string[]): Promise<Map<string, { name: string; url: string }>>;
}

async function getProductPresentationMap(
  merchantId: string,
  productIds: string[],
): Promise<Map<string, { name: string; url: string }>> {
  if (productIds.length === 0) {
    return new Map();
  }

  const serviceClient = getSupabaseServiceClient();
  const { data: products, error } = await serviceClient
    .from('products')
    .select('id, name, url')
    .eq('merchant_id', merchantId)
    .in('id', productIds);

  if (error || !products) {
    throw new Error(`Failed to load product presentation for multilingual chunk retrieval: ${error?.message || 'unknown error'}`);
  }

  return new Map(
    products.map((product: any) => [
      product.id,
      {
        name: String(product.name || 'Product'),
        url: String(product.url || ''),
      },
    ]),
  );
}

export const supabaseRetrievalBackend: RetrievalBackend = {
  embed: getQueryEmbedding,
  rpc: async (name, params) => {
    const { data, error } = await getSupabaseServiceClient().rpc(name, params);
    return { data, error: error ? { message: error.message } : null };
  },
  productPresentation: getProductPresentationMap,
};

/**
 * Keyword retrieval over the multilingual chunk index.
 *
 * Dense embeddings under-recall rare proper nouns — ingredient names, actives,
 * brand variants — which is the bulk of what a cosmetics buyer asks about. This
 * runs alongside the vector query and the two are fused by rank.
 * Failures are non-fatal: lexical is an additive channel, not a dependency.
 */
async function queryLexicalChunks(options: {
  merchantId: string;
  query: string;
  languageCode: string;
  productIds?: string[];
  matchCount: number;
  embeddingModel: string;
}, backend: RetrievalBackend): Promise<RAGResult[]> {
  const { merchantId, query, languageCode, productIds, matchCount, embeddingModel } = options;
  const scopedProductIds =
    Array.isArray(productIds) && productIds.length > 0 ? [...new Set(productIds)] : null;

  const { data: rows, error } = await backend.rpc('match_knowledge_chunks_i18n_lexical', {
    p_shop_id: merchantId,
    p_language_code: languageCode,
    p_query: query,
    p_product_ids: scopedProductIds,
    p_match_count: matchCount,
    p_embedding_model: embeddingModel,
  });

  if (error) {
    logger.warn({ error: error.message, merchantId }, 'Lexical chunk retrieval failed; continuing with dense only');
    return [];
  }

  return (Array.isArray(rows) ? rows : []).map((row: any) => ({
    chunkId: String(row.id),
    productId: String(row.product_id),
    productName: 'Product',
    productUrl: '',
    chunkText: String(row.chunk_text || ''),
    chunkIndex: Number(row.chunk_index || 0),
    // Lexical rank is not a cosine similarity and must not be compared to one.
    // Fusion is rank-based; this is carried only for observability.
    similarity: 0,
    sectionType: row.chunk_type ?? row.section_type ?? null,
    languageCode: row.language_code ?? languageCode,
  }));
}

/**
 * Reciprocal rank fusion.
 *
 * Chosen over score blending because cosine similarity and ts_rank live on
 * incomparable scales; RRF only needs the ordering within each channel. k=60 is
 * the standard constant from the original formulation and is deliberately not
 * tuned here, since there is no eval set to tune it against yet.
 */
export function fuseByReciprocalRank(
  dense: RAGResult[],
  lexical: RAGResult[],
): { results: RAGResult[]; scoreById: Map<string, number> } {
  const K = 60;
  const rawScore = new Map<string, number>();
  const byId = new Map<string, RAGResult>();

  const absorb = (list: RAGResult[]) => {
    list.forEach((result, index) => {
      const key = result.chunkId;
      rawScore.set(key, (rawScore.get(key) || 0) + 1 / (K + index + 1));
      // Prefer the dense copy when a chunk appears in both, since it carries a
      // real similarity score.
      if (!byId.has(key) || (byId.get(key)!.similarity === 0 && result.similarity > 0)) {
        byId.set(key, result);
      }
    });
  };

  absorb(dense);
  absorb(lexical);

  // Normalise to [0,1] so the section/name boosts in rerankResults stay
  // proportionate. Raw RRF scores sit around 1/61, which those boosts would
  // otherwise dominate completely.
  const maxScore = Math.max(...rawScore.values(), Number.EPSILON);
  const scoreById = new Map(
    [...rawScore.entries()].map(([key, value]) => [key, value / maxScore]),
  );

  const results = [...scoreById.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => byId.get(key)!)
    .filter(Boolean);

  return { results, scoreById };
}

async function queryLegacyKnowledgeBase(options: {
  merchantId: string;
  queryEmbedding: number[];
  productIds?: string[];
  topK: number;
  similarityThreshold: number;
}, backend: RetrievalBackend): Promise<RAGResult[]> {
  const { merchantId, queryEmbedding, productIds, topK, similarityThreshold } = options;
  const scopedProductIds =
    Array.isArray(productIds) && productIds.length > 0 ? [...new Set(productIds)] : null;

  const { data: rows, error } = await backend.rpc('match_knowledge_chunks', {
    query_embedding: JSON.stringify(queryEmbedding),
    match_merchant_id: merchantId,
    match_product_ids: scopedProductIds,
    match_threshold: similarityThreshold,
    match_count: topK,
  });

  if (error) {
    logger.warn({ error: error.message, merchantId }, 'Legacy knowledge_chunks fallback RPC failed');
    return [];
  }

  // Migration 018 added section_type / language_code to this RPC's return table
  // specifically so evidence prioritisation could use them. They were being
  // discarded here, which collapsed every legacy chunk to the default priority
  // and lost warnings/faq precedence exactly when quality was already degraded.
  return (Array.isArray(rows) ? rows : []).map((row: any) => ({
    chunkId: String(row.id),
    productId: String(row.product_id),
    productName: String(row.product_name || 'Product'),
    productUrl: String(row.product_url || ''),
    chunkText: String(row.chunk_text || ''),
    chunkIndex: Number(row.chunk_index || 0),
    similarity: Number(row.similarity || 0),
    sectionType: row.section_type ?? null,
    languageCode: row.language_code ?? null,
  }));
}

export async function queryKnowledgeBaseI18n(
  options: UnifiedRetrievalInput & { languageCode: string },
  backend: RetrievalBackend = supabaseRetrievalBackend,
): Promise<{
  query: string;
  results: RAGResult[];
  totalResults: number;
  executionTime: number;
  servedFrom: 'i18n' | 'legacy' | 'none';
}> {
  const startTime = Date.now();
  const {
    merchantId,
    question,
    productIds,
    topK = 5,
    similarityThreshold = DENSE_SIMILARITY_FLOOR,
    preferredSectionTypes,
    cacheKey,
    cacheTtlSeconds = 900,
    languageCode,
  } = options;

  const normalizedLanguage = normalizeLangCode(languageCode);
  const scopedProductIds =
    Array.isArray(productIds) && productIds.length > 0 ? [...new Set(productIds)] : undefined;
  const effectiveCacheKey = cacheKey ? `${cacheKey}:i18n:${normalizedLanguage}` : undefined;

  if (effectiveCacheKey) {
    const cached = await getCache<{ results: RAGResult[]; totalResults: number; servedFrom?: 'i18n' | 'legacy' | 'none' }>('rag_query_i18n_v1', effectiveCacheKey);
    if (cached) {
      return {
        query: question,
        results: cached.results,
        totalResults: cached.totalResults,
        executionTime: Date.now() - startTime,
        servedFrom: cached.servedFrom || (cached.results.length > 0 ? 'i18n' : 'none'),
      };
    }
  }

  const queryEmbedding = await backend.embed(question);
  const flags = getMultiLangRagFlags();
  // Fetch a wider candidate pool than topK so rerankResults has something to
  // actually rank. The previous expression multiplied by 3 unconditionally
  // (normalizedLanguage is always a non-empty string), so the ternary was dead.
  const dbMatchCount = Math.min(50, Math.max(topK * 4, 20));
  // Keyword channel runs concurrently with the dense query and is fused by rank
  // below. It adds exact-term recall for ingredient and brand-variant names,
  // where dense retrieval is weakest.
  const lexicalPromise = queryLexicalChunks({
    merchantId,
    query: question,
    languageCode: normalizedLanguage,
    productIds: scopedProductIds,
    matchCount: Math.min(20, dbMatchCount),
    embeddingModel: flags.embeddingModel,
  }, backend);
  const { data: rows, error } = await backend.rpc('match_knowledge_chunks_i18n', {
    p_shop_id: merchantId,
    p_language_code: normalizedLanguage,
    p_query_embedding: JSON.stringify(queryEmbedding),
    p_product_ids: scopedProductIds && scopedProductIds.length > 0 ? scopedProductIds : null,
    // Deliberately NOT passing preferredSectionTypes here. p_chunk_types is a
    // hard SQL filter, and the policy asks for labels the writers never emit
    // (ingredients / active_ingredients / claims / specs — production only has
    // identity / general / usage / warnings). Filtering on them made ingredient
    // questions structurally unanswerable: the INCI data was excluded and only
    // generic description chunks survived. Section preference is applied as a
    // ranking boost in rerankResults instead, which is what "preferred" means.
    p_chunk_types: null,
    p_source_types: null,
    p_match_threshold: similarityThreshold,
    p_match_count: dbMatchCount,
    p_embedding_model: flags.embeddingModel,
  });

  const lexicalResults = await lexicalPromise;

  if (error) {
    // Error, not warn: in production this fired on every question for months
    // (the DB function lacked p_embedding_model, see migration 050) and nobody
    // noticed, because the answer still came out of facts and instructions.
    logger.error(
      { error: error.message, code: (error as { code?: string }).code, merchantId, lexicalCount: lexicalResults.length },
      'i18n dense chunk query failed',
    );
  }

  // A failed dense query no longer throws the keyword channel away: when the
  // lexical search found chunks, they are served on their own below. Only with
  // nothing from either channel does the legacy table get a turn.
  if (error && lexicalResults.length === 0) {
    const legacyRaw = await queryLegacyKnowledgeBase({
      merchantId, queryEmbedding, productIds, topK: dbMatchCount, similarityThreshold,
    }, backend);
    const legacyResults = rerankResults({ question, results: legacyRaw, preferredSectionTypes, topK });
    return {
      query: question,
      results: legacyResults,
      totalResults: legacyResults.length,
      executionTime: Date.now() - startTime,
      servedFrom: 'legacy',
    };
  }

  let rawRows = !error && Array.isArray(rows) ? rows as any[] : [];

  // The product is known (order-scoped) but too little cleared the similarity
  // floor: short questions like "Alkol içeriyor mu?" or "Illatmentes?" embed
  // far from the chunk that answers them, and the answer uses an inflection
  // ("alkolsüz", "Illatanyagmentes") the keyword search misses. The floor
  // exists to keep unrelated products' text out; with the scope already
  // narrowed to this product, its nearest chunks are better context than a
  // half-empty result. Top up to topK, scoped queries only.
  if (!error && rawRows.length + lexicalResults.length < topK && scopedProductIds && scopedProductIds.length > 0) {
    const { data: scopedRows, error: scopedError } = await backend.rpc('match_knowledge_chunks_i18n', {
      p_shop_id: merchantId,
      p_language_code: normalizedLanguage,
      p_query_embedding: JSON.stringify(queryEmbedding),
      p_product_ids: scopedProductIds,
      p_chunk_types: null,
      p_source_types: null,
      p_match_threshold: 0,
      p_match_count: topK,
      p_embedding_model: flags.embeddingModel,
    });
    if (!scopedError && Array.isArray(scopedRows) && scopedRows.length > 0) {
      const have = new Set(rawRows.map((row) => String(row.id)));
      const added = (scopedRows as any[]).filter((row) => !have.has(String(row.id)));
      if (added.length > 0) {
        rawRows = [...rawRows, ...added];
        logger.info({ merchantId, topK, added: added.length }, 'rag_scoped_floor_topup');
      }
    }
  }

  let droppedWeakMatches = false;
  // No product context and no keyword match: weak dense matches here are
  // usually an off-topic question brushing against product text ("Mikor
  // érkezik a csomagom?" pulled four chunks at 0.33). Every real question in
  // the retrieval eval that relies on dense alone scores >= 0.5, so below
  // NO_CONTEXT_MIN_SIMILARITY the result is dropped rather than passed to the
  // model as "evidence". Scoped queries are exempt (see the top-up above).
  if (
    rawRows.length > 0 &&
    lexicalResults.length === 0 &&
    (!scopedProductIds || scopedProductIds.length === 0) &&
    Math.max(...rawRows.map((row) => Number(row.similarity || 0))) < NO_CONTEXT_MIN_SIMILARITY
  ) {
    logger.info({ merchantId, chunkCount: rawRows.length }, 'rag_no_context_weak_matches_dropped');
    rawRows = [];
    droppedWeakMatches = true;
  }

  // Only fall back to the legacy table when BOTH channels came up empty.
  if (rawRows.length === 0 && lexicalResults.length === 0) {
    // Not after dropping weak matches on purpose: the legacy table would only
    // bring the same off-topic text back.
    const legacyRaw = droppedWeakMatches ? [] : await queryLegacyKnowledgeBase({
      merchantId, queryEmbedding, productIds, topK: dbMatchCount, similarityThreshold,
    }, backend);
    if (legacyRaw.length > 0) {
      const legacyResults = rerankResults({ question, results: legacyRaw, preferredSectionTypes, topK });
      logger.info({ merchantId, topK, chunkCount: legacyResults.length }, 'i18n chunks empty, served from legacy knowledge_chunks');
      return {
        query: question,
        results: legacyResults,
        totalResults: legacyResults.length,
        executionTime: Date.now() - startTime,
        servedFrom: 'legacy',
      };
    }

    const response = {
      query: question,
      results: [] as RAGResult[],
      totalResults: 0,
      executionTime: Date.now() - startTime,
      servedFrom: 'none' as const,
    };
    // Cache misses briefly, not for the full TTL: a transient index gap used to
    // become 15 minutes of "no evidence" for that query.
    if (effectiveCacheKey) {
      void setCache('rag_query_i18n_v1', effectiveCacheKey, { results: response.results, totalResults: 0, servedFrom: 'none' }, Math.min(60, cacheTtlSeconds));
    }
    return response;
  }

  const denseResults: RAGResult[] = rawRows.map((row) => ({
    chunkId: String(row.id),
    productId: String(row.product_id),
    productName: 'Product',
    productUrl: '',
    chunkText: String(row.chunk_text || ''),
    chunkIndex: Number(row.chunk_index || 0),
    similarity: Number(row.similarity || 0),
    sectionType: row.chunk_type ?? row.section_type ?? null,
    languageCode: row.language_code ?? normalizedLanguage,
  }));

  const { results: fused, scoreById: fusedScores } = fuseByReciprocalRank(denseResults, lexicalResults);

  // Resolve product presentation once, over the union of both channels.
  const presentationMap = await backend.productPresentation(
    merchantId,
    [...new Set(fused.map((result) => result.productId).filter(Boolean))],
  );

  let results: RAGResult[] = fused.map((result) => {
    const meta = presentationMap.get(result.productId);
    return {
      ...result,
      productName: meta?.name || result.productName || 'Product',
      productUrl: meta?.url || result.productUrl || '',
    };
  });

  results = rerankResults({
    question,
    results,
    preferredSectionTypes,
    topK,
    // Rank on fused position, not cosine: lexical-only hits have similarity 0.
    baseScoreById: lexicalResults.length > 0 ? fusedScores : undefined,
  });

  if (lexicalResults.length > 0) {
    logger.info(
      {
        merchantId,
        denseCount: denseResults.length,
        lexicalCount: lexicalResults.length,
        fusedCount: fused.length,
        keptCount: results.length,
      },
      'rag_hybrid_fusion_applied',
    );
  }

  const response = {
    query: question,
    results,
    totalResults: results.length,
    executionTime: Date.now() - startTime,
    servedFrom: 'i18n' as const,
  };

  if (effectiveCacheKey) {
    void setCache('rag_query_i18n_v1', effectiveCacheKey, { results: response.results, totalResults: response.totalResults, servedFrom: 'i18n' }, cacheTtlSeconds);
  }

  return response;
}

/**
 * Attaches retrieval telemetry and emits a single structured log line.
 *
 * The question path — the dominant one in production — previously logged no
 * similarity scores and no chunk counts at all, so there was no way to tell a
 * good answer from one synthesised with zero retrieved evidence.
 */
function finalizeRetrieval(
  base: {
    query: string;
    results: RAGResult[];
    totalResults: number;
    executionTime: number;
    servedFrom: 'i18n' | 'legacy' | 'none';
  },
  context: {
    merchantId: string;
    userLang: string;
    effectiveLanguage: string;
    usedFallback: boolean;
    fallbackLanguage: string | null;
  },
): UnifiedRetrievalOutput {
  const top = Number(maxSimilarity(base.results).toFixed(4));
  const mean = meanSimilarity(base.results);

  logger.info(
    {
      merchantId: context.merchantId,
      chunkCount: base.results.length,
      maxSimilarity: top,
      meanSimilarity: mean,
      servedFrom: base.servedFrom,
      retrievalMs: base.executionTime,
      userLang: context.userLang,
      effectiveLanguage: context.effectiveLanguage,
      usedFallback: context.usedFallback,
    },
    'rag_retrieval_completed',
  );

  return {
    ...base,
    effectiveLanguage: context.effectiveLanguage,
    usedFallback: context.usedFallback,
    fallbackLanguage: context.fallbackLanguage,
    maxSimilarity: top,
    meanSimilarity: mean,
  };
}

/** Best dense match below which another service language is tried. */
const LANGUAGE_FALLBACK_SIMILARITY = DENSE_SIMILARITY_FLOOR + 0.05;

export class UnifiedRetrievalService {
  constructor(
    private shopSettingsService = new ShopSettingsService(),
    private translationService = new TranslationService(),
  ) {}

  async retrieve(input: UnifiedRetrievalInput): Promise<UnifiedRetrievalOutput> {
    const userLang = normalizeLangCode(input.userLang);
    const settings = await this.shopSettingsService.getOrCreate(input.merchantId, input.question);
    const serviceLanguages = [...new Set(
      (settings.enabled_langs || []).map((lang) => normalizeLangCode(lang)).filter(Boolean),
    )];
    const replyLanguages =
      serviceLanguages.length > 0
        ? serviceLanguages
        : ['en'];
    const primaryLanguage = replyLanguages.includes(userLang) ? userLang : replyLanguages[0];
    const readPrimary = async (language: string, query: string, cacheKey?: string) =>
      queryKnowledgeBaseI18n({
        ...input,
        question: query,
        userLang: language,
        cacheKey,
        languageCode: language,
      });

    const primaryQuestion =
      primaryLanguage === userLang
        ? input.question
        : await this.translationService.translateText(
            input.question,
            userLang,
            primaryLanguage,
            {
              merchantId: input.merchantId,
              feature: 'unified_retrieval_service_language_translation',
              metadata: {
                stage: 'service_language_entry',
                original_lang: userLang,
                service_lang: primaryLanguage,
              },
            },
          );
    const primary = await readPrimary(primaryLanguage, primaryQuestion, input.cacheKey);
    const fallbackLanguage = replyLanguages.find((language) => language !== primaryLanguage) || null;
    // Another service language is tried (one translation call and a second
    // retrieval) only when the primary language found nothing, or only weak
    // dense matches. This compared against 0.55, which most relevant matches
    // never reach with text-embedding-3-small, so nearly every question paid
    // for the translation.
    const shouldTryFallback =
      Boolean(fallbackLanguage)
      && (
        primary.results.length === 0
        || maxSimilarity(primary.results) < LANGUAGE_FALLBACK_SIMILARITY
      );

    if (!shouldTryFallback) {
      return finalizeRetrieval(primary, {
        merchantId: input.merchantId,
        userLang,
        effectiveLanguage: primaryLanguage,
        usedFallback: primaryLanguage !== userLang,
        fallbackLanguage: primaryLanguage !== userLang ? primaryLanguage : null,
      });
    }

    let translatedQuestion: string;
    try {
      translatedQuestion = await this.translationService.translateText(
        input.question,
        userLang,
        fallbackLanguage as string,
        {
          merchantId: input.merchantId,
          feature: 'unified_retrieval_query_fallback',
          metadata: {
            stage: 'query_fallback',
            original_lang: userLang,
            fallback_lang: fallbackLanguage,
          },
        },
      );
    } catch (translationError) {
      logger.warn(
        { error: translationError instanceof Error ? translationError.message : 'unknown', merchantId: input.merchantId },
        'Translation fallback failed, returning primary-language results',
      );
      return finalizeRetrieval(primary, {
        merchantId: input.merchantId,
        userLang,
        effectiveLanguage: primaryLanguage,
        usedFallback: primaryLanguage !== userLang,
        fallbackLanguage: primaryLanguage !== userLang ? primaryLanguage : null,
      });
    }

    const fallback = await readPrimary(
      fallbackLanguage as string,
      translatedQuestion,
      input.cacheKey ? `${input.cacheKey}:fallback:${fallbackLanguage}` : undefined,
    );

    if (fallback.results.length === 0 || maxSimilarity(fallback.results) < maxSimilarity(primary.results)) {
      return finalizeRetrieval(primary, {
        merchantId: input.merchantId,
        userLang,
        effectiveLanguage: primaryLanguage,
        usedFallback: primaryLanguage !== userLang,
        fallbackLanguage: primaryLanguage !== userLang ? primaryLanguage : null,
      });
    }

    return finalizeRetrieval(fallback, {
      merchantId: input.merchantId,
      userLang,
      effectiveLanguage: fallbackLanguage as string,
      usedFallback: true,
      fallbackLanguage: fallbackLanguage as string,
    });
  }
}
