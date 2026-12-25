import { beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({
  createMerchantProduct: vi.fn(),
  deleteMerchantProduct: vi.fn(),
  draftMerchantProductInstructions: vi.fn(),
  enrichMerchantProductFromUrl: vi.fn(),
  generateMerchantProductEmbeddings: vi.fn(),
  previewMerchantProductAnswer: vi.fn(),
  prepareMerchantProductKnowledge: vi.fn(),
  resetMerchantProductKnowledge: vi.fn(),
  scrapeMerchantProduct: vi.fn(),
}));
const persistProductSetup = vi.hoisted(() => vi.fn());

vi.mock('../platform.server', () => platform);
vi.mock('../services/planService.server', () => ({ releaseRecipeProducts: vi.fn() }));
vi.mock('./embeddedAuth.server', () => ({
  authenticateEmbeddedAdmin: vi.fn(async () => ({ session: { shop: 'demo.myshopify.com' } })),
}));
vi.mock('./bulkDraft.server', () => ({
  dismissBulkDraft: vi.fn(),
  startBulkDraft: vi.fn(),
  startBulkPrepare: vi.fn(),
}));
vi.mock('./productSetup.server', () => ({
  persistProductSetup,
  getActionErrorMessage: async (error: unknown, fallback: string) =>
    error instanceof Response ? ((await error.clone().json()).error ?? fallback) : fallback,
}));

import { handleProductAction } from './productActions.server';

const run = (fields: Record<string, string>) =>
  handleProductAction(
    new Request('https://app.test/app/products', { method: 'POST', body: new URLSearchParams(fields) })
  );
const apiError = (status: number, error: string) => new Response(JSON.stringify({ error }), { status });

describe('handleProductAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('answers an API failure as a result for that product, so the page keeps the text', async () => {
    persistProductSetup.mockRejectedValue(apiError(500, 'Internal server error'));
    const result = await run({ intent: 'save-setup', selected_product_id: 'gid://1' });
    expect(result).toMatchObject({ ok: false, selectedProductId: 'gid://1' });
    expect(result.error).not.toContain('Internal server error');
  });

  it('passes on what the API said about a refused request', async () => {
    persistProductSetup.mockRejectedValue(apiError(400, 'Video link is not valid'));
    expect((await run({ intent: 'save-setup', selected_product_id: 'gid://1' })).error).toBe(
      'Video link is not valid'
    );
  });

  it('leaves redirects and session errors to the Shopify auth flow', async () => {
    for (const status of [302, 401]) {
      const response = new Response(status === 401 ? '{}' : null, { status });
      persistProductSetup.mockRejectedValue(response);
      await expect(run({ intent: 'save-setup' })).rejects.toBe(response);
    }
  });

  it('does not report the AI as updated when that step failed after the save', async () => {
    persistProductSetup.mockResolvedValue({ ok: true, productId: 'p1', selectedProductId: 'gid://1' });
    platform.prepareMerchantProductKnowledge.mockRejectedValue(apiError(502, 'down'));
    const result = await run({ intent: 'save-setup', selected_product_id: 'gid://1' });
    expect(result.ok).toBe(true);
    expect(result.message).toContain("weren't updated");
  });

  it('fails "Update AI answers" when the step reports an error', async () => {
    platform.generateMerchantProductEmbeddings.mockResolvedValue({
      stepOutcome: { step: 'generate_ai_knowledge', status: 'error', error: 'No content' },
    });
    expect(
      await run({ intent: 'embeddings', productId: 'p1', shopifyProductId: 'gid://1', hasContent: 'true' })
    ).toMatchObject({ ok: false, error: 'No content', selectedProductId: 'gid://1' });
  });

  it('keeps a created manual source when only its extra source fails', async () => {
    platform.createMerchantProduct.mockResolvedValue({ product: { id: 'p1' } });
    platform.enrichMerchantProductFromUrl.mockRejectedValue(apiError(422, 'Unreadable'));
    const result = await run({ intent: 'create', name: 'A', url: 'https://a.test', enrichmentUrl: 'b.test' });
    expect(result).toMatchObject({ ok: true, productId: 'p1' });
    expect(result.message).toContain("couldn't be read");
  });
});
