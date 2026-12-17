import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnifiedRetrievalService } from './unifiedRetrieval.js';
import { getSupabaseServiceClient } from '@recete/shared';

vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: vi.fn(),
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('./cache.js', () => ({
  getCache: vi.fn(async () => null),
  setCache: vi.fn(),
}));

vi.mock('./embeddings.js', () => ({
  generateEmbedding: vi.fn(async () => ({ embedding: new Array(1536).fill(0.1) })),
}));

describe('UnifiedRetrievalService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('prefers multilingual chunk retrieval when available', async () => {
    (getSupabaseServiceClient as any).mockReturnValue({
      rpc: vi.fn(async () => ({
        data: [
          {
            id: 'c1',
            product_id: 'p1',
            language_code: 'tr',
            chunk_text: 'Kullanim bilgisi',
            chunk_index: 0,
            chunk_type: 'usage',
            section_type: 'usage',
            similarity: 0.91,
          },
        ],
        error: null,
      })),
      from: vi.fn(() => ({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        in: vi.fn(async () => ({
          data: [{ id: 'p1', name: 'Prod 1', url: 'https://example.com/p1' }],
          error: null,
        })),
      })),
    });

    const service = new UnifiedRetrievalService(
      { getOrCreate: vi.fn(async () => ({ default_source_lang: 'hu', enabled_langs: ['tr', 'en'] })) } as any,
      { translateText: vi.fn() } as any,
    );

    const result = await service.retrieve({
      merchantId: 'm1',
      question: 'Bu urun nasil kullanilir?',
      userLang: 'tr',
      productIds: ['p1'],
      topK: 5,
      similarityThreshold: 0.6,
      preferredSectionTypes: ['usage'],
    });

    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.productId).toBe('p1');
    expect(result.effectiveLanguage).toBe('tr');
    expect(result.usedFallback).toBe(false);
  });

  it('falls back to legacy retrieval when multilingual chunk retrieval errors', async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === 'match_knowledge_chunks_i18n') {
        return {
          data: null,
          error: { message: 'rpc failed' },
        };
      }

      // Lexical retrieval runs concurrently with the dense query. Here it finds
      // nothing, so the legacy table gets its turn. (When it does find chunks,
      // they are served instead: see the next test.)
      if (fn === 'match_knowledge_chunks_i18n_lexical') {
        return { data: [], error: null };
      }

      return {
        data: [
          {
            id: 'legacy-1',
            product_id: 'p1',
            product_name: 'Legacy Product',
            product_url: 'https://example.com/p1',
            chunk_text: 'Legacy usage guidance',
            chunk_index: 0,
            similarity: 0.77,
          },
        ],
        error: null,
      };
    });

    (getSupabaseServiceClient as any).mockReturnValue({
      rpc,
      from: vi.fn(),
    });

    const service = new UnifiedRetrievalService(
      { getOrCreate: vi.fn(async () => ({ default_source_lang: 'en', enabled_langs: ['en'] })) } as any,
      { translateText: vi.fn() } as any,
    );

    const result = await service.retrieve({
      merchantId: 'm1',
      question: 'How to use?',
      userLang: 'en',
      productIds: ['p1'],
    });

    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.productId).toBe('p1');
    expect(result.results[0]?.productName).toBe('Legacy Product');
    expect(result.effectiveLanguage).toBe('en');
    expect(result.usedFallback).toBe(false);
    // Assert which RPCs ran rather than a raw count, so adding a retrieval
    // channel does not break this test for the wrong reason.
    const calledFns = rpc.mock.calls.map(([fn]) => fn);
    expect(calledFns).toContain('match_knowledge_chunks_i18n');
    expect(calledFns).toContain('match_knowledge_chunks');
    expect(result.servedFrom).toBe('legacy');
  });

  it('serves keyword matches when the dense query errors, instead of dropping them', async () => {
    // Production for months: the dense function lacked p_embedding_model and
    // failed every call (PGRST202), and the keyword rows were thrown away.
    const rpc = vi.fn(async (fn: string) => {
      if (fn === 'match_knowledge_chunks_i18n') {
        return { data: null, error: { message: 'Could not find the function', code: 'PGRST202' } };
      }
      if (fn === 'match_knowledge_chunks_i18n_lexical') {
        return {
          data: [
            {
              id: 'lex-1',
              product_id: 'p1',
              language_code: 'hu',
              chunk_text: 'Naponta kétszer, tiszta bőrre.',
              chunk_index: 0,
              chunk_type: 'usage',
              section_type: 'usage',
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    (getSupabaseServiceClient as any).mockReturnValue({
      rpc,
      from: vi.fn(() => ({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        in: vi.fn(async () => ({
          data: [{ id: 'p1', name: 'Prod 1', url: 'https://example.com/p1' }],
          error: null,
        })),
      })),
    });

    const service = new UnifiedRetrievalService(
      { getOrCreate: vi.fn(async () => ({ default_source_lang: 'hu', enabled_langs: ['hu'] })) } as any,
      { translateText: vi.fn() } as any,
    );

    const result = await service.retrieve({
      merchantId: 'm1',
      question: 'Hányszor használjam naponta?',
      userLang: 'hu',
      productIds: ['p1'],
    });

    expect(result.servedFrom).toBe('i18n');
    expect(result.results.map((r) => r.chunkId)).toEqual(['lex-1']);
    expect(result.results[0]?.productName).toBe('Prod 1');
    const calledFns = rpc.mock.calls.map(([fn]) => fn);
    expect(calledFns).not.toContain('match_knowledge_chunks');
  });
});

describe('UnifiedRetrievalService evidence rules', () => {
  const productsFrom = () => ({
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn(async () => ({ data: [{ id: 'p1', name: 'Prod 1', url: '' }], error: null })),
  });
  const row = (id: string, similarity: number) => ({
    id, product_id: 'p1', language_code: 'hu', chunk_text: `chunk ${id}`, chunk_index: 0,
    chunk_type: 'general', section_type: 'general', similarity,
  });
  const makeService = () => new UnifiedRetrievalService(
    { getOrCreate: vi.fn(async () => ({ default_source_lang: 'hu', enabled_langs: ['hu'] })) } as any,
    { translateText: vi.fn(async (t: string) => t) } as any,
  );

  beforeEach(() => vi.clearAllMocks());

  it('drops weak dense matches when there is no product context and no keyword match', async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === 'match_knowledge_chunks_i18n') return { data: [row('a', 0.33), row('b', 0.31)], error: null };
      return { data: [], error: null };
    });
    (getSupabaseServiceClient as any).mockReturnValue({ rpc, from: vi.fn(productsFrom) });

    const result = await makeService().retrieve({ merchantId: 'm1', question: 'Mikor érkezik a csomagom?', userLang: 'hu' });

    expect(result.results).toHaveLength(0);
    // The legacy table is not asked to bring the same text back.
    expect(rpc.mock.calls.map(([fn]) => fn)).not.toContain('match_knowledge_chunks');
  });

  it('tops a known product up to topK with its nearest chunks below the floor', async () => {
    const rpc = vi.fn(async (fn: string, args: any) => {
      if (fn === 'match_knowledge_chunks_i18n') {
        return args.p_match_threshold === 0
          ? { data: [row('a', 0.31), row('b', 0.22), row('c', 0.18)], error: null }
          : { data: [row('a', 0.31)], error: null };
      }
      return { data: [], error: null };
    });
    (getSupabaseServiceClient as any).mockReturnValue({ rpc, from: vi.fn(productsFrom) });

    const result = await makeService().retrieve({
      merchantId: 'm1', question: 'Illatmentes?', userLang: 'hu', productIds: ['p1'], topK: 3,
    });

    expect(result.results.map((r) => r.chunkId).sort()).toEqual(['a', 'b', 'c']);
  });
});
