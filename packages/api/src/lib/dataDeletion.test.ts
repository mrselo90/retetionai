import { beforeEach, describe, expect, it, vi } from 'vitest';

type Call = { table: string; op: string; values?: unknown; filters: Array<[string, string, unknown]> };

const db = vi.hoisted(() => ({
  calls: [] as Call[],
  users: [] as Array<Record<string, unknown>>,
  // table -> error returned for any write on it
  errors: {} as Record<string, { message: string; code?: string }>,
}));

function chain(table: string) {
  const call: Call = { table, op: 'select', filters: [] };
  const c: Record<string, unknown> = {};
  for (const method of ['eq', 'in', 'contains', 'is', 'limit']) {
    c[method] = (column: string, value: unknown) => {
      call.filters.push([method, column, value]);
      return c;
    };
  }
  c.select = () => c;
  c.delete = () => {
    call.op = 'delete';
    db.calls.push(call);
    return c;
  };
  c.update = (values: unknown) => {
    call.op = 'update';
    call.values = values;
    db.calls.push(call);
    return c;
  };
  c.then = (resolve: (value: unknown) => unknown) => {
    if (call.op !== 'select') return resolve({ error: db.errors[table] ?? null });
    return resolve({ data: table === 'users' ? db.users : [], error: null });
  };
  return c;
}

vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: () => ({ from: (table: string) => chain(table) }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  unlinkWhatsAppBestEffort: vi.fn(async () => true),
}));

import {
  clearMerchantDataKeepMerchant,
  DataDeletionError,
  permanentlyDeleteMerchantData,
  permanentlyDeleteUserData,
} from './dataDeletion.js';
import { encryptPhone } from './encryption.js';

const tables = () => db.calls.map((call) => call.table);
const allWrites = () => JSON.stringify(db.calls.map((call) => call.values ?? null));

describe('permanentlyDeleteMerchantData', () => {
  beforeEach(() => {
    db.calls = [];
    db.users = [];
    db.errors = {};
  });

  it('deletes rows with non-cascading foreign keys first and the merchant last', async () => {
    await permanentlyDeleteMerchantData('m1');
    const order = tables();
    for (const blocker of ['return_prevention_attempts', 'feedback_requests', 'abandoned_carts']) {
      expect(order.indexOf(blocker)).toBeLessThan(order.indexOf('conversations'));
      expect(order.indexOf(blocker)).toBeLessThan(order.indexOf('orders'));
      expect(order.indexOf(blocker)).toBeLessThan(order.indexOf('users'));
    }
    expect(order.indexOf('abandoned_carts')).toBeLessThan(order.indexOf('integrations'));
    expect(order[order.length - 1]).toBe('merchants');
    expect(db.calls[db.calls.length - 1].op).toBe('delete');
  });

  it('never writes deleted_at', async () => {
    await permanentlyDeleteMerchantData('m1');
    expect(allWrites()).not.toContain('deleted_at');
  });

  it('skips a table that does not exist but stops on any other error, naming the step', async () => {
    db.errors.feedback_requests = { message: 'relation does not exist', code: '42P01' };
    db.errors.orders = { message: 'column does not exist', code: '42703' };

    const error = await permanentlyDeleteMerchantData('m1').catch((e) => e);
    expect(error).toBeInstanceOf(DataDeletionError);
    expect(error.step).toBe('orders');
    expect(error.completedSteps).toContain('feedback_requests');
    expect(tables()).not.toContain('merchants');
  });
});

describe('clearMerchantDataKeepMerchant', () => {
  beforeEach(() => {
    db.calls = [];
    db.users = [];
    db.errors = {};
  });

  it('resets settings first, keeps billing state and never deletes the merchant', async () => {
    await clearMerchantDataKeepMerchant('m1');

    expect(db.calls[0]).toMatchObject({ table: 'merchants', op: 'update' });
    const values = db.calls[0].values as Record<string, unknown>;
    expect(values).not.toHaveProperty('subscription_status');
    expect(values).not.toHaveProperty('subscription_plan');
    expect(values).not.toHaveProperty('deleted_at');

    const deleted = db.calls.filter((call) => call.op === 'delete').map((call) => call.table);
    expect(deleted).not.toContain('merchants');
    expect(deleted).not.toContain('platform_ai_settings');
    expect(deleted).not.toContain('subscription_plans');
    expect(deleted).not.toContain('merchant_addons');
    expect(deleted).not.toContain('usage_tracking');
    expect(deleted).not.toContain('gdpr_jobs');

    const shopSettings = db.calls.find((call) => call.table === 'shop_settings');
    expect(shopSettings?.filters).toContainEqual(['eq', 'shop_id', 'm1']);
  });

  it('a failed settings reset deletes nothing', async () => {
    db.errors.merchants = { message: 'check violation', code: '23514' };
    const error = await clearMerchantDataKeepMerchant('m1').catch((e) => e);
    expect(error).toBeInstanceOf(DataDeletionError);
    expect(error.step).toBe('merchant settings');
    expect(db.calls.filter((call) => call.op === 'delete')).toHaveLength(0);
  });

  it('a failure part way reports the failed step and what already ran', async () => {
    db.errors.users = { message: 'boom', code: 'XX000' };
    const error = await clearMerchantDataKeepMerchant('m1').catch((e) => e);
    expect(error).toBeInstanceOf(DataDeletionError);
    expect(error.step).toBe('users');
    expect(error.completedSteps).toEqual(
      expect.arrayContaining(['merchant settings', 'conversations', 'orders'])
    );
    expect(error.completedSteps).not.toContain('products');
  });
});

describe('permanentlyDeleteUserData', () => {
  beforeEach(() => {
    db.calls = [];
    db.errors = {};
    db.users = [
      {
        id: 'u1',
        phone: encryptPhone('+905551112233'),
        email: 'Jane@Example.com',
        shopify_customer_id: '77',
      },
    ];
  });

  it("deletes the WhatsApp outbox/inbox rows by the user's phone, not only by user_id", async () => {
    await permanentlyDeleteUserData('u1', 'm1');

    const outboundByPhone = db.calls.find(
      (call) => call.table === 'whatsapp_outbound_events' && call.filters.some((f) => f[1] === 'to_phone')
    );
    expect(outboundByPhone?.op).toBe('delete');
    expect(outboundByPhone?.filters).toContainEqual(['eq', 'merchant_id', 'm1']);

    const inbound = db.calls.find((call) => call.table === 'whatsapp_inbound_events');
    expect(inbound?.filters).toContainEqual([
      'in',
      'from_phone',
      expect.arrayContaining(['+905551112233']),
    ]);

    const events = db.calls.filter((call) => call.table === 'external_events');
    const filters = JSON.stringify(events.map((call) => call.filters));
    expect(filters).toContain('+905551112233');
    expect(filters).toContain('jane@example.com');
    expect(filters).toContain('"77"');

    // No outbound row is kept with its number and text.
    expect(db.calls.some((call) => call.op === 'update')).toBe(false);
    expect(tables()[tables().length - 1]).toBe('users');
  });
});
