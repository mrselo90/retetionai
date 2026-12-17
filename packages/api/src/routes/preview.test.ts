import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

/**
 * The pre-plan preview: its allowance (3 drafts, 5 questions, lifetime; 3
 * owner test messages a day) is enforced by the API, a failed model call gives
 * the allowance back, and the paid-plan gate is not involved.
 */
const state = vi.hoisted(() => ({
  usage: null as null | { drafts_used: number; questions_used: number; draft_keys: string[] },
  products: [] as Array<{ id: string; name: string; external_id: string | null }>,
  instructions: [] as Array<{
    product_id: string;
    usage_instructions: string;
    recipe_summary: string | null;
    prevention_tips: string | null;
  }>,
  ownerTestCount: 0,
  connection: null as any,
  funnel: [] as Array<{ merchant_id: string; event: string }>,
  draftFails: false,
  sends: [] as any[],
  rpcCalls: [] as Array<{ fn: string; args: any }>,
}));

function fakeClient() {
  function builder(table: string) {
    const q: any = { table, filters: {} as Record<string, any>, head: false };
    const self: any = {
      select: (_cols?: string, opts?: { head?: boolean }) => {
        q.head = Boolean(opts?.head);
        return self;
      },
      eq: (col: string, val: any) => ((q.filters[col] = val), self),
      neq: () => self,
      gte: () => self,
      not: () => self,
      order: () => self,
      limit: () => self,
      in: (col: string, vals: any[]) => ((q.filters[`in:${col}`] = vals), self),
      upsert: async (row: any) => {
        if (
          table === 'merchant_funnel_events' &&
          !state.funnel.some((f) => f.merchant_id === row.merchant_id && f.event === row.event)
        ) {
          state.funnel.push({ merchant_id: row.merchant_id, event: row.event });
        }
        return { error: null };
      },
      maybeSingle: async () => {
        if (table === 'merchant_preview_usage') return { data: state.usage, error: null };
        if (table === 'merchants')
          return { data: { name: 'Store', persona_settings: {} }, error: null };
        return { data: null, error: null };
      },
      then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject),
    };
    function run() {
      if (table === 'products') {
        let rows = state.products;
        if (q.filters['in:external_id'])
          rows = rows.filter((p) => q.filters['in:external_id'].includes(p.external_id));
        if (q.filters['in:id']) rows = rows.filter((p) => q.filters['in:id'].includes(p.id));
        return { data: rows, error: null };
      }
      if (table === 'product_instructions') {
        let rows = state.instructions;
        if (q.filters['in:product_id'])
          rows = rows.filter((r) => q.filters['in:product_id'].includes(r.product_id));
        return { data: rows, error: null };
      }
      if (table === 'whatsapp_outbound_events')
        return { count: state.ownerTestCount, data: null, error: null };
      return { data: [], error: null };
    }
    return self;
  }

  return {
    from: (table: string) => builder(table),
    rpc: async (fn: string, args: any) => {
      state.rpcCalls.push({ fn, args });
      state.usage ??= { drafts_used: 0, questions_used: 0, draft_keys: [] };
      const column = args.p_kind === 'drafts' ? 'drafts_used' : 'questions_used';
      if (fn === 'consume_preview_allowance') {
        const granted = Math.min(args.p_requested, Math.max(args.p_limit - state.usage[column], 0));
        state.usage[column] += granted;
        return { data: granted, error: null };
      }
      if (fn === 'release_preview_allowance') {
        state.usage[column] = Math.max(state.usage[column] - args.p_amount, 0);
        return { data: null, error: null };
      }
      if (fn === 'add_preview_draft_keys') {
        state.usage.draft_keys = [...new Set([...state.usage.draft_keys, ...args.p_keys])];
        return { data: null, error: null };
      }
      return { data: null, error: { message: 'unknown rpc' } };
    },
  };
}

vi.mock('../middleware/auth.js', () => ({
  authMiddleware: vi.fn(async (c: any, next: any) => {
    c.set('merchantId', 'merchant-1');
    await next();
  }),
}));

vi.mock('@recete/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@recete/shared')>();
  const client = fakeClient();
  return {
    ...actual,
    getSupabaseServiceClient: vi.fn(() => client),
    getWhatsAppConnection: vi.fn(async () => state.connection),
    recordFunnelEvent: vi.fn(async (merchantId: string, event: string) => {
      state.funnel.push({ merchant_id: merchantId, event });
      return true;
    }),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  };
});

vi.mock('../lib/llm/draftInstructions.js', () => ({
  draftProductInstructions: vi.fn(
    async (_merchantId: string, products: Array<{ key: string; title: string }>) => {
      if (state.draftFails) throw new Error('openai down');
      return products.map((p) => ({
        key: p.key,
        usage_instructions: `Use ${p.title} daily.`,
        prevention_tips: '',
        recipe_summary: `${p.title} summary.`,
      }));
    }
  ),
}));

vi.mock('../lib/groundedAnswer.js', () => ({
  generateGroundedProductAnswer: vi.fn(async () => ({ answer: 'Twice a day.' })),
}));

vi.mock('../lib/botInfo.js', () => ({ getMerchantBotInfo: vi.fn(async () => ({})) }));

vi.mock('../lib/whatsappOutbox.js', () => ({
  sendTrackedWhatsAppMessage: vi.fn(async (input: any) => {
    state.sends.push(input);
    return { success: true, outboxId: 'o-1' };
  }),
}));

import previewRoutes from './preview.js';
import { generateGroundedProductAnswer } from '../lib/groundedAnswer.js';

const app = new Hono().route('/api/preview', previewRoutes);

const PRODUCT_ID = '11111111-1111-4111-8111-111111111111';

function post(path: string, body: unknown) {
  return app.request(`/api/preview${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const product = (n: number) => ({ key: `gid://shopify/Product/${n}`, title: `Serum ${n}` });

describe('preview routes', () => {
  beforeEach(() => {
    state.usage = null;
    state.products = [];
    state.instructions = [];
    state.ownerTestCount = 0;
    state.connection = null;
    state.funnel = [];
    state.draftFails = false;
    state.sends = [];
    state.rpcCalls = [];
    vi.mocked(generateGroundedProductAnswer).mockClear();
  });

  it('drafts at most 3 products for the lifetime of the store, then asks for a plan', async () => {
    let res = await post('/drafts', { products: [product(1), product(2)] });
    expect(res.status).toBe(200);
    let body = await res.json();
    expect(body.drafts).toHaveLength(2);
    expect(body.usage).toMatchObject({ draftsUsed: 2, draftsLeft: 1 });

    // Two more asked, one left: only one is drafted.
    res = await post('/drafts', { products: [product(3), product(4)] });
    body = await res.json();
    expect(body.drafts.map((d: any) => d.key)).toEqual([product(3).key]);
    expect(body.usage).toMatchObject({ draftsUsed: 3, draftsLeft: 0 });

    res = await post('/drafts', { products: [product(5)] });
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({
      error: 'PreviewLimitReached',
      message: 'Pick a plan to keep going.',
    });
  });

  it('refuses more than 3 products in one request', async () => {
    const res = await post('/drafts', {
      products: [product(1), product(2), product(3), product(4)],
    });
    expect(res.status).toBe(400);
  });

  it('does not spend the allowance twice on a product already drafted', async () => {
    await post('/drafts', { products: [product(1)] });
    const res = await post('/drafts', { products: [product(1)] });
    expect((await res.json()).drafts).toEqual([]);
    expect(state.usage?.drafts_used).toBe(1);
  });

  it('gives the allowance back when the model call fails', async () => {
    state.draftFails = true;
    const res = await post('/drafts', { products: [product(1), product(2)] });
    expect(res.status).toBe(502);
    expect(state.usage?.drafts_used).toBe(0);
    expect(state.usage?.draft_keys).toEqual([]);
  });

  it('answers 5 questions, then asks for a plan', async () => {
    state.products = [{ id: PRODUCT_ID, name: 'Serum', external_id: 'gid://shopify/Product/1' }];
    state.instructions = [
      {
        product_id: PRODUCT_ID,
        usage_instructions: 'Two drops.',
        recipe_summary: null,
        prevention_tips: null,
      },
    ];
    for (let i = 0; i < 5; i++) {
      const res = await post('/answer', { question: 'How often?', product_id: PRODUCT_ID });
      expect(res.status).toBe(200);
      expect((await res.json()).answer).toBe('Twice a day.');
    }
    const res = await post('/answer', { question: 'How often?', product_id: PRODUCT_ID });
    expect(res.status).toBe(402);
    expect(generateGroundedProductAnswer).toHaveBeenCalledTimes(5);
    expect(state.funnel).toContainEqual({
      merchant_id: 'merchant-1',
      event: 'preview_question_asked',
    });
  });

  it('does not spend a question on a product without instructions', async () => {
    const res = await post('/answer', { question: 'How often?', product_id: PRODUCT_ID });
    expect(res.status).toBe(404);
    expect(state.usage).toBeNull();
  });

  it('returns the drafted products with their messages, and records preview_viewed', async () => {
    state.usage = { drafts_used: 1, questions_used: 2, draft_keys: ['gid://shopify/Product/1'] };
    state.products = [{ id: PRODUCT_ID, name: 'Serum', external_id: 'gid://shopify/Product/1' }];
    state.instructions = [
      {
        product_id: PRODUCT_ID,
        usage_instructions: 'Apply two drops on dry skin.',
        recipe_summary: 'Light serum.',
        prevention_tips: null,
      },
    ];
    const res = await app.request('/api/preview');
    const body = await res.json();
    expect(body.usage).toMatchObject({ draftsLeft: 2, questionsLeft: 3 });
    expect(body.language).toBe('en');
    expect(body.drafts[0]).toMatchObject({ productId: PRODUCT_ID, name: 'Serum' });
    expect(body.drafts[0].message).toContain('Apply two drops on dry skin.');
    expect(body.welcome).toContain('Serum');
    expect(state.funnel).toContainEqual({ merchant_id: 'merchant-1', event: 'preview_viewed' });
  });

  describe('test message to the owner', () => {
    it('needs a linked number', async () => {
      const res = await post('/test-message', {});
      expect(res.status).toBe(409);
      expect(state.sends).toEqual([]);
    });

    it("sends to the store's own number as an owner test, not a customer message", async () => {
      state.connection = { status: 'connected', phone_e164: '+447700900000' };
      const res = await post('/test-message', {});
      expect(res.status).toBe(200);
      expect(state.sends[0]).toMatchObject({
        to: '+447700900000',
        messageKind: 'owner_test',
        typedByPerson: true,
      });
      expect(state.sends[0].text).toMatch(/^Recete test message\./);
      expect(state.funnel).toContainEqual({
        merchant_id: 'merchant-1',
        event: 'test_message_sent',
      });
    });

    it('allows 3 a day', async () => {
      state.connection = { status: 'connected', phone_e164: '+447700900000' };
      state.ownerTestCount = 3;
      const res = await post('/test-message', {});
      expect(res.status).toBe(429);
      expect(state.sends).toEqual([]);
    });
  });
});
