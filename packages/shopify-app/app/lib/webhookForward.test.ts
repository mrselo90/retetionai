import { describe, expect, it } from 'vitest';
import { PlatformWebhookForwardError, isUninstallForwardDone } from './webhookForward';

describe('isUninstallForwardDone', () => {
  it('treats 404 and 410 from the platform as already uninstalled', () => {
    expect(isUninstallForwardDone(new PlatformWebhookForwardError(404, 'Integration not found'))).toBe(true);
    expect(isUninstallForwardDone(new PlatformWebhookForwardError(410, ''))).toBe(true);
  });

  it('fails the webhook on server errors so Shopify retries', () => {
    expect(isUninstallForwardDone(new PlatformWebhookForwardError(500, 'boom'))).toBe(false);
    expect(isUninstallForwardDone(new PlatformWebhookForwardError(503, ''))).toBe(false);
  });

  it('fails the webhook on network errors and timeouts', () => {
    expect(isUninstallForwardDone(new Error('fetch failed'))).toBe(false);
    expect(isUninstallForwardDone(new DOMException('The operation timed out.', 'TimeoutError'))).toBe(false);
  });

  it('keeps the status and body in the message', () => {
    expect(new PlatformWebhookForwardError(502, '').message).toBe(
      'Platform webhook forward failed with 502: empty body'
    );
  });
});
