import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as crypto from 'crypto';

type Op = { method: string; args: unknown[] };
type Call = { table: string; ops: Op[] };

const db = vi.hoisted(() => ({
  calls: [] as Call[],
  // Decides what an awaited query resolves to.
  resolve: (_call: { table: string; ops: { method: string; args: unknown[] }[] }) =>
    ({ data: null, error: null }) as { data: unknown; error: unknown },
}));

function chain(table: string) {
  const call: Call = { table, ops: [] };
  db.calls.push(call);
  const c: Record<string, unknown> = {};
  for (const method of ['select', 'insert', 'update', 'eq', 'in', 'is', 'contains', 'order', 'limit']) {
    c[method] = (...args: unknown[]) => {
      call.ops.push({ method, args });
      return c;
    };
  }
  const settle = async () => db.resolve(call);
  c.single = () => {
    call.ops.push({ method: 'single', args: [] });
    return settle();
  };
  c.maybeSingle = () => {
    call.ops.push({ method: 'maybeSingle', args: [] });
    return settle();
  };
  c.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => settle().then(resolve, reject);
  return c;
}

vi.mock('@recete/shared', async () => ({
  ...(await vi.importActual<object>('@recete/shared')),
  getSupabaseServiceClient: () => ({ from: (table: string) => chain(table) }),
  unlinkWhatsAppBestEffort: vi.fn(async () => true),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../queues.js', () => ({ addCommerceEventJob: vi.fn(async () => ({ id: 'job' })) }));
vi.mock('../middleware/rateLimit.js', () => ({
  webhookRateLimitMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
}));

import webhooks from './webhooks.js';
import { addCommerceEventJob } from '../queues.js';

const SHOP = 'test-shop.myshopify.com';
const INTEGRATION = { id: 'int-1', merchant_id: 'm1', status: 'active', auth_data: { shop: SHOP }, updated_at: null };

function has(call: Call, method: string, ...args: unknown[]) {
  return call.ops.some((op) => op.method === method && args.every((a, i) => op.args[i] === a));
}

async function post(topic: string, body: unknown) {
  const raw = JSON.stringify(body);
  const secret = process.env.SHOPIFY_API_SECRET || 'test-secret';
  const hmac = crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('base64');
  return webhooks.request('/commerce/shopify', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-shopify-shop-domain': SHOP,
      'x-shopify-topic': topic,
      'x-shopify-hmac-sha256': hmac,
    },
    body: raw,
  });
}

const order = {
  id: 123456,
  order_number: 1001,
  phone: '+905551112233',
  financial_status: 'paid',
  line_items: [{ id: 1, product_id: 2, name: 'P', quantity: 1, price: '1.00' }],
  customer: { id: 9, phone: '+905551112233' },
  created_at: '2026-12-14T10:00:00Z',
  updated_at: '2026-12-14T10:00:00Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  db.calls = [];
});

describe('duplicate Shopify delivery (23505)', () => {
  function setup(existing: Record<string, unknown> | null, readError: unknown = null) {
    db.resolve = (call) => {
      if (call.table === 'integrations') return { data: [INTEGRATION], error: null };
      if (call.table === 'external_events' && call.ops.some((o) => o.method === 'insert')) {
        return { data: null, error: { code: '23505', message: 'duplicate key' } };
      }
      if (call.table === 'external_events') return { data: existing, error: readError };
      return { data: null, error: null };
    };
  }

  it('re-queues a stored event that was never processed', async () => {
    setup({ id: 'ev-1', merchant_id: 'm1', processed_at: null, received_at: new Date().toISOString() });

    const res = await post('orders/create', order);

    expect(res.status).toBe(200);
    expect(addCommerceEventJob).toHaveBeenCalledWith({ externalEventId: 'ev-1', merchantId: 'm1' }, { delayMs: 0 });
  });

  it('does not re-queue an event already processed', async () => {
    setup({ id: 'ev-1', merchant_id: 'm1', processed_at: new Date().toISOString(), received_at: new Date().toISOString() });

    const res = await post('orders/create', order);

    expect(res.status).toBe(200);
    expect(addCommerceEventJob).not.toHaveBeenCalled();
  });

  it('does not re-queue an old unprocessed row (written before processed_at was kept)', async () => {
    setup({ id: 'ev-1', merchant_id: 'm1', processed_at: null, received_at: '2020-01-01T00:00:00Z' });

    const res = await post('orders/create', order);

    expect(res.status).toBe(200);
    expect(addCommerceEventJob).not.toHaveBeenCalled();
  });

  it('answers 500 when queueing fails again, so Shopify retries', async () => {
    setup({ id: 'ev-1', merchant_id: 'm1', processed_at: null, received_at: new Date().toISOString() });
    vi.mocked(addCommerceEventJob).mockRejectedValueOnce(new Error('redis down'));

    const res = await post('orders/create', order);

    expect(res.status).toBe(500);
  });

  it('answers 500 when the stored event cannot be read', async () => {
    setup(null, { message: 'db down' });

    const res = await post('orders/create', order);

    expect(res.status).toBe(500);
    expect(addCommerceEventJob).not.toHaveBeenCalled();
  });
});

describe('app/uninstalled', () => {
  function setup(failTable?: string) {
    db.resolve = (call) => {
      if (call.table === 'integrations' && call.ops.some((o) => o.method === 'select')) {
        return { data: [INTEGRATION], error: null };
      }
      if (call.table === failTable) return { data: null, error: { message: 'db down' } };
      return { data: null, error: null };
    };
  }

  it('cancels pending tasks by merchant_id and marks the integration uninstalled last', async () => {
    setup();

    const res = await post('app/uninstalled', { id: 1 });

    expect(res.status).toBe(200);
    const writes = db.calls.filter((c) => c.ops.some((o) => o.method === 'update'));
    expect(writes.map((c) => c.table)).toEqual(['merchants', 'scheduled_tasks', 'integrations']);
    const tasks = writes[1];
    expect(has(tasks, 'eq', 'merchant_id', 'm1')).toBe(true);
    expect(tasks.ops.some((o) => o.method === 'in')).toBe(false);
    expect(db.calls.some((c) => c.table === 'users')).toBe(false);
  });

  it.each(['merchants', 'scheduled_tasks', 'integrations'])(
    'answers 500 when the %s update fails, so Shopify retries',
    async (table) => {
      setup(table);

      const res = await post('app/uninstalled', { id: 1 });

      expect(res.status).toBe(500);
    }
  );

  it('leaves the integration active when an earlier step fails, so the retry finds it', async () => {
    setup('merchants');

    await post('app/uninstalled', { id: 1 });

    const integrationWrites = db.calls.filter(
      (c) => c.table === 'integrations' && c.ops.some((o) => o.method === 'update')
    );
    expect(integrationWrites).toHaveLength(0);
  });
});

describe('app_subscriptions/update', () => {
  const body = { app_subscription: { admin_graphql_api_id: 'gid://shopify/AppSubscription/77', status: 'ACTIVE', name: 'Growth' } };
  const respond = (merchantError: unknown) => {
    db.resolve = (call) =>
      call.table === 'integrations' ? { data: [INTEGRATION], error: null } : { data: null, error: merchantError };
  };

  it('answers 200 once the plan is stored', async () => {
    respond(null);
    expect((await post('app_subscriptions/update', body)).status).toBe(200);
  });

  it('answers 500 when it could not be stored, so Shopify sends it again', async () => {
    respond({ message: 'timeout' });
    expect((await post('app_subscriptions/update', body)).status).toBe(500);
  });
});
