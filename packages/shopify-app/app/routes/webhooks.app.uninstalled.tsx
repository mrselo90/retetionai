import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { forwardWebhookToPlatform } from "../platform.server";
import { syncShopUninstalled } from "../services/billingUsage.server";
import { isUninstallForwardDone } from "../lib/webhookForward";

export const action = async ({ request }: ActionFunctionArgs) => {
  const forwardRequest = request.clone();
  const { shop, session, topic } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);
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

  // Webhook requests can trigger multiple times and after an app has already been uninstalled.
  // If this webhook already ran, the session may have been deleted previously.
  if (session) {
    await db.session.deleteMany({ where: { shop } });
  }

  return new Response(null, { status: forwardFailed ? 500 : 200 });
};
