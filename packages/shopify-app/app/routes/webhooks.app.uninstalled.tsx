import type { ActionFunctionArgs } from "react-router";
import { verifyWebhook } from "../lib/webhookAuth.server";
import db from "../db.server";
import { forwardWebhookToPlatform } from "../platform.server";
import { syncShopUninstalled } from "../services/billingUsage.server";
import { isUninstallForwardDone } from "../lib/webhookForward";
import { isAppInstalled } from "../lib/offlineToken.server";

/** Older than this, the webhook is a retry and the store may be back. */
const RETRY_AFTER_MS = 2 * 60_000;

export const action = async ({ request }: ActionFunctionArgs) => {
  const forwardRequest = request.clone();
  const { shop, topic, triggeredAt } = await verifyWebhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Shopify retries for hours. A merchant who reinstalled meanwhile must not
  // lose the new install to the old uninstall. If Shopify can't be asked, this
  // throws and the webhook is retried.
  if (triggeredAt && Date.now() - triggeredAt.getTime() > RETRY_AFTER_MS && (await isAppInstalled(shop))) {
    console.warn(`[app-uninstalled] ignored a late webhook: ${shop} has the app installed again`);
    return new Response(null, { status: 200 });
  }

  await syncShopUninstalled(shop);

  let forwardFailed = false;
  try {
    await forwardWebhookToPlatform(forwardRequest, "/webhooks/commerce/shopify");
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (isUninstallForwardDone(err)) {
      // 404/410 means the platform already removed this integration — not an error on uninstall.
      console.warn(`[app-uninstalled] platform already uninstalled ${shop}: ${message}`);
    } else {
      // Anything else leaves the store active on the platform. Fail the webhook
      // so Shopify redelivers it (the platform side is safe to repeat).
      console.error(`[app-uninstalled] platform forward failed for ${shop}: ${message}`);
      forwardFailed = true;
    }
  }

  // The tokens died with the install. A repeat finds nothing to delete.
  await db.session.deleteMany({ where: { shop } });

  return new Response(null, { status: forwardFailed ? 500 : 200 });
};
