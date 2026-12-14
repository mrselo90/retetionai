/**
 * Errors from forwarding a Shopify webhook to the platform API.
 * Pure (no server imports) so routes and tests can share it.
 */

export class PlatformWebhookForwardError extends Error {
  constructor(
    readonly status: number,
    bodyText: string
  ) {
    super(`Platform webhook forward failed with ${status}: ${bodyText || 'empty body'}`);
    this.name = 'PlatformWebhookForwardError';
  }
}

/**
 * On app/uninstalled, a 404/410 from the platform means the integration is
 * already gone (an earlier delivery finished the job), which is success.
 * Anything else — a 5xx, a timeout, a network error — must fail the webhook
 * so Shopify redelivers it; otherwise the store stays active on our side.
 */
export function isUninstallForwardDone(err: unknown): boolean {
  return err instanceof PlatformWebhookForwardError && (err.status === 404 || err.status === 410);
}
