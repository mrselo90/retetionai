import type { ActionFunctionArgs } from "react-router";
import { verifyWebhook } from "../lib/webhookAuth.server";
import { forwardWebhookToPlatform } from "../platform.server";
import db from "../db.server";
import { redactShopLocalData } from "../lib/shopRedact.server";
import { isAppInstalled } from "../lib/offlineToken.server";

function getComplianceForwardPath(topic: string) {
  switch (topic) {
    case "CUSTOMERS_DATA_REQUEST":
      return "/api/webhooks/shopify/gdpr/customers/data_request";
    case "CUSTOMERS_REDACT":
      return "/api/webhooks/shopify/gdpr/customers/redact";
    case "SHOP_REDACT":
      return "/api/webhooks/shopify/gdpr/shop/redact";
    default:
      throw new Error(`Unsupported compliance webhook topic: ${topic}`);
  }
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const forwardRequest = request.clone();
  // 401 on a bad signature, as Shopify's review checks.
  const { topic, shop } = await verifyWebhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Sent 48 hours after an uninstall. A store that reinstalled in between is a
  // live store: deleting it would take its products, orders and customers.
  if (topic === "SHOP_REDACT" && (await isAppInstalled(shop))) {
    console.warn(`[shop-redact] skipped: ${shop} has the app installed again`);
    return new Response(null, { status: 200 });
  }

  // Forward first: if it fails this throws, Shopify redelivers, and the local
  // rows are still there for the next attempt.
  await forwardWebhookToPlatform(forwardRequest, getComplianceForwardPath(topic));

  if (topic === "SHOP_REDACT") {
    // The platform deletes its copy; this deletes the shell's own (shop row,
    // usage, receipts, product map, bulk jobs, sessions). Idempotent.
    try {
      await redactShopLocalData(db, shop);
    } catch (error) {
      console.error(`[shop-redact] local data delete failed for ${shop}`, error);
      return new Response(null, { status: 500 });
    }
  }

  return new Response(null, { status: 200 });
};
