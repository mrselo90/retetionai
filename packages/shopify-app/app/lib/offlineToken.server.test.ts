import { Session } from '@shopify/shopify-app-react-router/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ session: undefined as unknown, saved: [] as unknown[] }));
vi.mock('../shopify.server', () => ({
  sessionStorage: {
    loadSession: async () => store.session,
    storeSession: async (session: unknown) => void store.saved.push(session),
  },
}));

import { isAppInstalled, loadOfflineSession } from './offlineToken.server';

const SHOP = 'a.myshopify.com';
const session = (minutesLeft: number) =>
  new Session({
    id: `offline_${SHOP}`,
    shop: SHOP,
    state: '',
    isOnline: false,
    accessToken: 'old',
    refreshToken: 'refresh-old',
    expires: new Date(Date.now() + minutesLeft * 60_000),
  });
const answer = (status: number, body: unknown = {}) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));

beforeEach(() => {
  store.session = undefined;
  store.saved = [];
});
afterEach(() => vi.unstubAllGlobals());

describe('loadOfflineSession', () => {
  it('uses a live token as it is', async () => {
    store.session = session(30);
    answer(500);
    expect(await loadOfflineSession(SHOP)).toMatchObject({ status: 'ok', session: { accessToken: 'old' } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refreshes an old token and stores the rotated pair', async () => {
    store.session = session(1);
    answer(200, { access_token: 'new', refresh_token: 'refresh-new', expires_in: 3600 });
    expect(await loadOfflineSession(SHOP)).toMatchObject({ status: 'ok', session: { accessToken: 'new' } });
    expect(store.saved[0]).toMatchObject({ id: `offline_${SHOP}`, accessToken: 'new', refreshToken: 'refresh-new' });
  });

  it('tells a refused refresh from an outage', async () => {
    store.session = session(-10);
    answer(400);
    expect((await loadOfflineSession(SHOP)).status).toBe('refused');
    answer(503);
    expect((await loadOfflineSession(SHOP)).status).toBe('unavailable');
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('ECONNRESET'))));
    expect((await loadOfflineSession(SHOP)).status).toBe('unavailable');
  });
});

describe('isAppInstalled', () => {
  it('is true only when Shopify accepts the token', async () => {
    expect(await isAppInstalled(SHOP)).toBe(false);
    store.session = session(30);
    answer(200, { data: { currentAppInstallation: { id: 'gid://shopify/AppInstallation/1' } } });
    expect(await isAppInstalled(SHOP)).toBe(true);
    answer(401);
    expect(await isAppInstalled(SHOP)).toBe(false);
  });

  it('throws instead of guessing when Shopify is down', async () => {
    store.session = session(30);
    answer(503);
    await expect(isAppInstalled(SHOP)).rejects.toThrow();
  });
});
