import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { forwardWebhookToPlatform } from "../platform.server";
import db from "../db.server";
import { redactShopLocalData } from "../lib/shopRedact.server";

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
  let topic: string;
  let shop: string;

  try {
    const webhookContext = await authenticate.webhook(request);
    topic = webhookContext.topic;
    shop = webhookContext.shop;
  } catch (error) {
    console.warn("Rejected compliance webhook due to invalid Shopify signature.", error);
    return new Response("Unauthorized", { status: 401 });
  }

  console.log(`Received ${topic} webhook for ${shop}`);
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
