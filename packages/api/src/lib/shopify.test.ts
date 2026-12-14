import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'crypto';

let verifyShopifyHmac: (query: Record<string, string>) => boolean;

function sign(params: Record<string, string>): string {
  const message = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');
  return crypto.createHmac('sha256', 'test-shopify-secret').update(message).digest('hex');
}

describe('verifyShopifyHmac', () => {
  beforeAll(async () => {
    // The module reads the secret at import time.
    process.env.SHOPIFY_API_SECRET = 'test-shopify-secret';
    ({ verifyShopifyHmac } = await import('./shopify.js'));
  });

  const params = { code: 'abc', shop: 'demo.myshopify.com', state: 's', timestamp: '1700000000' };

  it('accepts a correctly signed query', () => {
    expect(verifyShopifyHmac({ ...params, hmac: sign(params) })).toBe(true);
  });

  it('rejects a tampered, truncated or missing hmac without throwing', () => {
    const good = sign(params);
    const flipped = (good[0] === 'a' ? 'b' : 'a') + good.slice(1);
    expect(verifyShopifyHmac({ ...params, hmac: flipped })).toBe(false);
    expect(verifyShopifyHmac({ ...params, hmac: good.slice(0, 10) })).toBe(false);
    expect(verifyShopifyHmac({ ...params, shop: 'evil.myshopify.com', hmac: good })).toBe(false);
    expect(verifyShopifyHmac({ ...params })).toBe(false);
  });
});
