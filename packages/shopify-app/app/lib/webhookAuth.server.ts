import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Checks a Shopify webhook's signature and nothing else.
 *
 * authenticate.webhook() from the Shopify library also loads the shop's offline
 * session and refreshes its token when it is about to expire. After an
 * uninstall Shopify refuses that refresh, so the library threw before our
 * handler ran: app/uninstalled answered 500, and shop/redact two days later the
 * same. The store then stayed active on our side and its data was never
 * deleted. A webhook that needs no Admin API call must not depend on a token.
 *
 * Throws a Response: 405, 400 (headers missing) or 401 (bad signature).
 */
export async function verifyWebhook(
  request: Request,
  secret = process.env.SHOPIFY_API_SECRET || ""
): Promise<{ shop: string; topic: string; triggeredAt: Date | null }> {
  if (request.method !== "POST") throw new Response(null, { status: 405 });

  const hmac = request.headers.get("x-shopify-hmac-sha256");
  const shop = request.headers.get("x-shopify-shop-domain")?.trim().toLowerCase();
  const topic = request.headers.get("x-shopify-topic");
  if (!hmac || !shop || !topic) throw new Response(null, { status: 400 });

  // An empty secret would accept anything signed with an empty key.
  if (!secret) {
    console.error("[webhook] SHOPIFY_API_SECRET is not configured");
    throw new Response(null, { status: 500 });
  }

  const body = Buffer.from(await request.arrayBuffer());
  const expected = createHmac("sha256", secret).update(body).digest();
  const received = Buffer.from(hmac, "base64");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    throw new Response(null, { status: 401 });
  }

  // The library's form: "shop/redact" -> "SHOP_REDACT".
  const triggered = Date.parse(request.headers.get("x-shopify-triggered-at") ?? "");
  return {
    shop,
    topic: topic.toUpperCase().replace(/[/.]/g, "_"),
    triggeredAt: Number.isFinite(triggered) ? new Date(triggered) : null,
  };
}
