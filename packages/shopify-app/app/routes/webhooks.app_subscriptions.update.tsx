import type { ActionFunctionArgs } from "react-router";
import { unauthenticated } from "../shopify.server";
import { verifyWebhook } from "../lib/webhookAuth.server";
import { PlatformWebhookForwardError } from "../lib/webhookForward";
import { forwardWebhookToPlatform } from "../platform.server";
import { syncShopSubscriptionFromAdmin } from "../services/billingUsage.server";

/** The shop's Admin client, or null when it has no usable token (uninstalled). */
async function adminFor(shop: string) {
  try {
    return (await unauthenticated.admin(shop)).admin;
  } catch (error) {
    const reason = error instanceof Response ? `HTTP ${error.status}` : error instanceof Error ? error.message : String(error);
    console.warn(`[app-subscriptions-update] no Admin access for ${shop}: ${reason}`);
    return null;
  }
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const forwardRequest = request.clone();
  const { topic, shop } = await verifyWebhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // The platform first: it carries the plan's end, which must arrive even when
  // the shop's token is dead. A 404 means the platform doesn't know the store
  // yet (first install, before install-sync); anything else is retried, or a
  // cancelled plan would stay active.
  try {
    await forwardWebhookToPlatform(forwardRequest, "/webhooks/commerce/shopify");
  } catch (err) {
    console.error(`[${topic}] Platform forward failed for ${shop}:`, err instanceof Error ? err.message : err);
    if (!(err instanceof PlatformWebhookForwardError && err.status === 404)) {
      return new Response(null, { status: 500 });
    }
  }

  const admin = await adminFor(shop);
  if (admin) await syncShopSubscriptionFromAdmin(shop, admin);

  return new Response(null, { status: 200 });
};
