import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

const state = vi.hoisted(() => ({
  authMethod: 'internal' as string,
  user: { merchant_id: 'merchant-1' } as Record<string, unknown> | null,
  deleteUser: vi.fn(async () => ({ error: null })),
  permanentlyDeleteMerchantData: vi.fn(async () => undefined),
  permanentlyDeleteUserData: vi.fn(async () => undefined),
  clearMerchantDataKeepMerchant: vi.fn(async (): Promise<string[]> => []),
}));

vi.mock('../middleware/auth.js', () => ({
  authMiddleware: vi.fn(async (c: any, next: any) => {
    c.set('merchantId', 'merchant-1');
    c.set('authMethod', state.authMethod);
    await next();
  }),
}));

vi.mock('@recete/shared', () => {
  const query = () => {
    const q: any = {
      select: () => q,
      eq: () => q,
      order: () => q,
      single: async () => ({ data: state.user, error: null }),
      then: (resolve: any) => resolve({ data: [], error: null }),
    };
    return q;
  };
  return {
    getSupabaseServiceClient: () => ({
      from: () => query(),
      auth: { admin: { deleteUser: state.deleteUser } },
    }),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

vi.mock('../lib/dataDeletion.js', async () => {
  const actual = await vi.importActual<typeof import('../lib/dataDeletion.js')>(
    '../lib/dataDeletion.js'
  );
  return {
    DataDeletionError: actual.DataDeletionError,
    permanentlyDeleteMerchantData: state.permanentlyDeleteMerchantData,
    permanentlyDeleteUserData: state.permanentlyDeleteUserData,
    clearMerchantDataKeepMerchant: state.clearMerchantDataKeepMerchant,
  };
});
vi.mock('../lib/dataExport.js', () => ({ exportMerchantData: vi.fn(), exportUserData: vi.fn() }));
vi.mock('../lib/shopifyGdprJobs.js', () => ({ processShopifyGdprJob: vi.fn() }));
vi.mock('../lib/personalDataAudit.js', () => ({ logPersonalDataAccess: vi.fn() }));

import gdprRoutes from './gdpr.js';
import memberRoutes from './members.js';
import { DataDeletionError } from '../lib/dataDeletion.js';

const app = new Hono()
  .route('/api/gdpr', gdprRoutes)
  .route('/api/merchants/me/members', memberRoutes);

const del = (path: string, body: unknown) =>
  app.request(path, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('GDPR deletion endpoints', () => {
  beforeEach(() => {
    state.authMethod = 'internal';
    state.user = { merchant_id: 'merchant-1' };
    state.deleteUser.mockClear();
    state.permanentlyDeleteMerchantData.mockReset();
    state.permanentlyDeleteUserData.mockReset();
  });

  it('a non-permanent merchant delete request performs the deletion, keeping the response fields', async () => {
    const res = await del('/api/gdpr/delete', { confirm: true });
    expect(res.status).toBe(200);
    expect(state.permanentlyDeleteMerchantData).toHaveBeenCalledWith('merchant-1');
    const body = await res.json();
    expect(body.message).toBe('Data permanently deleted');
    expect(typeof body.permanent_deletion_at).toBe('string');
    expect(typeof body.deletion_scheduled_at).toBe('string');
  });

  it('a permanent merchant delete keeps its old response', async () => {
    const res = await del('/api/gdpr/delete', { confirm: true, permanent: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      message: 'Data permanently deleted',
      warning: 'This action is irreversible',
    });
  });

  it('a dashboard (jwt) merchant delete also removes the login', async () => {
    state.authMethod = 'jwt';
    await del('/api/gdpr/delete', { confirm: true, permanent: true });
    expect(state.deleteUser).toHaveBeenCalledWith('merchant-1');
  });

  it('a failed deletion returns a fixed error', async () => {
    state.permanentlyDeleteMerchantData.mockRejectedValueOnce(new Error('relation secret_table'));
    const res = await del('/api/gdpr/delete', { confirm: true, permanent: true });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret_table');
  });

  it('a user delete request always deletes permanently, scoped to the merchant', async () => {
    const userId = '11111111-1111-4111-8111-111111111111';
    const res = await del(`/api/gdpr/users/${userId}/delete`, { confirm: true });
    expect(res.status).toBe(200);
    expect(state.permanentlyDeleteUserData).toHaveBeenCalledWith(userId, 'merchant-1');
  });

  it("a user of another merchant is not deleted", async () => {
    state.user = null;
    const userId = '11111111-1111-4111-8111-111111111111';
    const res = await del(`/api/gdpr/users/${userId}/delete`, { confirm: true, permanent: true });
    expect(res.status).toBe(404);
    expect(state.permanentlyDeleteUserData).not.toHaveBeenCalled();
  });
});

describe('team members', () => {
  it('invite, role change and removal are disabled', async () => {
    const invite = await app.request('/api/merchants/me/members/invite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'someone@example.com', role: 'admin' }),
    });
    expect(invite.status).toBe(501);
    expect((await invite.json()).error).toBe('Team members are not available yet');

    expect((await app.request('/api/merchants/me/members/x', { method: 'PUT' })).status).toBe(501);
    expect((await app.request('/api/merchants/me/members/x', { method: 'DELETE' })).status).toBe(501);
  });

  it('the list carries no emails or acceptance state', async () => {
    const res = await app.request('/api/merchants/me/members');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.members).toEqual([]);
  });
});

describe('DataDeletionError', () => {
  it('names the failed step', () => {
    const error = new DataDeletionError('orders', ['conversations'], 'boom');
    expect(error.step).toBe('orders');
    expect(error.completedSteps).toEqual(['conversations']);
  });
});
