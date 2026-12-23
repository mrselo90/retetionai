import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  calls: [] as Array<{ table: string; op: string; filters: Array<[string, string, unknown]> }>,
  inserts: [] as Array<{ table: string; rows: unknown }>,
  users: [{ id: 'u1' }, { id: 'u2' }] as Array<Record<string, unknown>>,
  failDeleteOn: null as string | null,
}));

function chain(table: string) {
  let op = 'select';
  const filters: Array<[string, string, unknown]> = [];
  const c: Record<string, unknown> = {};
  for (const method of ['eq', 'in', 'contains', 'is', 'limit']) {
    c[method] = (column: string, value: unknown) => {
      filters.push([method, column, value]);
      return c;
    };
  }
  c.select = () => c;
  c.delete = () => {
    op = 'delete';
    db.calls.push({ table, op, filters });
    return c;
  };
  c.insert = (rows: unknown) => {
    db.inserts.push({ table, rows });
    return Promise.resolve({ error: null });
  };
  c.then = (resolve: (value: unknown) => unknown) => {
    if (op === 'delete') {
      return resolve({ error: db.failDeleteOn === table ? { message: 'boom' } : null });
    }
    return resolve({ data: table === 'users' ? db.users : [], error: null });
  };
  return c;
}

vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: () => ({ from: (table: string) => chain(table) }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('./dataDeletion.js', () => ({ permanentlyDeleteMerchantData: vi.fn() }));
vi.mock('./shopifyIntegrationLookup.js', () => ({ findShopifyIntegration: vi.fn() }));
vi.mock('./phoneLookup.js', () => ({ normalizeAndHashPhone: vi.fn() }));
const notifyMerchantOfDataRequest = vi.hoisted(() => vi.fn(async () => true));
vi.mock('./notifications.js', () => ({ notifyMerchantOfDataRequest }));
vi.mock('./cache.js', () => ({ invalidateMerchantOverviewCache: vi.fn(async () => undefined) }));
vi.mock('./dataExport.js', () => ({ exportUserData: vi.fn(async (id: string) => ({ user: id })) }));

import { processShopifyGdprJob } from './shopifyGdprJobs.js';
import { encryptPhone } from './encryption.js';

const payload = { shop_domain: 'shop.myshopify.com', customer: { id: 42, email: 'a@example.com' } };

describe('Shopify GDPR jobs', () => {
  beforeEach(() => {
    db.calls = [];
    db.inserts = [];
    db.failDeleteOn = null;
    db.users = [{ id: 'u1' }, { id: 'u2' }];
  });

  it("a redact deletes WhatsApp and order events by the matched users' own stored phone", async () => {
    db.users = [{ id: 'u1', phone: encryptPhone('+905551112233') }];
    await processShopifyGdprJob('j1', 'customers_redact', payload, 'm1');

    const inbound = db.calls.find((call) => call.table === 'whatsapp_inbound_events');
    expect(inbound?.filters).toContainEqual(['in', 'from_phone', expect.arrayContaining(['+905551112233', '905551112233'])]);
    const outboundByPhone = db.calls.find(
      (call) => call.table === 'whatsapp_outbound_events' && call.filters.some((f) => f[1] === 'to_phone')
    );
    expect(outboundByPhone).toBeDefined();
    const eventsByPhone = db.calls.filter(
      (call) =>
        call.table === 'external_events' &&
        call.filters.some(
          (f) => f[0] === 'contains' && JSON.stringify(f[2]).includes('+905551112233')
        )
    );
    expect(eventsByPhone.length).toBeGreaterThan(0);
  });

  it('a redact deletes the customer exports with the customer', async () => {
    await processShopifyGdprJob('j1', 'customers_redact', payload, 'm1');
    const tables = db.calls.map((call) => call.table);
    expect(tables).toContain('gdpr_exports');
    expect(tables.indexOf('gdpr_exports')).toBeLessThan(tables.lastIndexOf('users'));
  });

  it('a redact whose delete fails fails the job instead of completing', async () => {
    db.failDeleteOn = 'conversations';
    await expect(processShopifyGdprJob('j1', 'customers_redact', payload, 'm1')).rejects.toThrow(
      'Redact step "conversations" failed'
    );
    expect(db.calls.map((call) => call.table)).not.toContain('users');
  });

  it('a data request exports every matched customer record', async () => {
    await processShopifyGdprJob('j1', 'customers_data_request', payload, 'm1');
    const exportInsert = db.inserts.find((insert) => insert.table === 'gdpr_exports');
    expect(exportInsert?.rows).toEqual([
      expect.objectContaining({ user_id: 'u1', payload: expect.objectContaining({ user: 'u1', order_events: [] }) }),
      expect.objectContaining({ user_id: 'u2', payload: expect.objectContaining({ user: 'u2' }) }),
    ]);
  });

  it('a data request without a matching user still leaves the merchant an answer, and tells them', async () => {
    db.users = [];
    await processShopifyGdprJob('j1', 'customers_data_request', payload, 'm1');
    expect(db.inserts.find((insert) => insert.table === 'gdpr_exports')?.rows).toEqual([
      expect.objectContaining({
        user_id: null,
        payload: { customer: { shopify_customer_id: '42', email: 'a@example.com', phone: null }, order_events: [] },
      }),
    ]);
    expect(notifyMerchantOfDataRequest).toHaveBeenCalledWith('m1');
  });

  it('a redact without a matching user still erases their order events and exports', async () => {
    db.users = [];
    await processShopifyGdprJob('j1', 'customers_redact', payload, 'm1');
    const erased = db.calls.map((call) => `${call.table} ${JSON.stringify(call.filters.at(-1)?.[2])}`);
    expect(erased).toContain('external_events {"customer":{"shopify_customer_id":"42"}}');
    expect(erased).toContain('external_events {"customer":{"email":"a@example.com"}}');
    expect(erased).toContain('gdpr_exports {"customer":{"shopify_customer_id":"42"}}');
  });
});
