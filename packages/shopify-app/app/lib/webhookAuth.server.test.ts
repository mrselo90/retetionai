import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyWebhook } from './webhookAuth.server';

const SECRET = 'test-secret';
const BODY = '{"id":1,"note":"çay"}';

function webhook(headers: Record<string, string | null> = {}, body = BODY) {
  const all: Record<string, string | null> = {
    'x-shopify-hmac-sha256': createHmac('sha256', SECRET).update(BODY).digest('base64'),
    'x-shopify-shop-domain': 'Example.myshopify.com',
    'x-shopify-topic': 'shop/redact',
    ...headers,
  };
  return new Request('https://app.test/webhooks', {
    method: 'POST',
    body,
    headers: Object.entries(all).filter((h): h is [string, string] => h[1] !== null),
  });
}
const status = (request: Request, secret = SECRET) =>
  verifyWebhook(request, secret).then(
    () => 200,
    (error: unknown) => (error as Response).status
  );

describe('verifyWebhook', () => {
  it('needs only the signature: no session, no token refresh', async () => {
    expect(await verifyWebhook(webhook(), SECRET)).toEqual({
      shop: 'example.myshopify.com',
      topic: 'SHOP_REDACT',
      triggeredAt: null,
    });
    expect((await verifyWebhook(webhook({ 'x-shopify-topic': 'app/uninstalled' }), SECRET)).topic).toBe('APP_UNINSTALLED');
  });

  it('answers 401 to a wrong signature or a changed body', async () => {
    expect(await status(webhook({ 'x-shopify-hmac-sha256': 'bm9wZQ==' }))).toBe(401);
    expect(await status(webhook({}, '{"id":2}'))).toBe(401);
    expect(await status(webhook(), 'another-secret')).toBe(401);
  });

  it('answers 400 to missing headers and never accepts an empty secret', async () => {
    expect(await status(webhook({ 'x-shopify-hmac-sha256': null }))).toBe(400);
    expect(await status(webhook({ 'x-shopify-topic': null }))).toBe(400);
    const signedWithNothing = createHmac('sha256', '').update(BODY).digest('base64');
    expect(await status(webhook({ 'x-shopify-hmac-sha256': signedWithNothing }), '')).toBe(500);
  });
});
