import type { ActionFunctionArgs } from "react-router";
import { hasInternalSecret } from "../lib/internalSecret.server";
import { loadOfflineSession } from "../lib/offlineToken.server";

/**
 * POST /internal/offline-token — current offline access token for a shop.
 *
 * This app owns each shop's expiring offline token: it is refreshed in
 * the Session table when it is within five minutes of expiry. The platform API
 * and workers used to keep their own copy from install-sync with no refresh
 * token, so it died an hour after install. Shopify keeps one token chain per app
 * and store, and refreshing from two places retires each other's tokens, so they
 * ask here instead of refreshing themselves.
 */

// One refresh per shop at a time in this process: concurrent refreshes from the
// same refresh token race each other's rotation.
const inFlight = new Map<string, Promise<Response>>();

async function loadToken(shop: string): Promise<Response> {
  const result = await loadOfflineSession(shop);
  switch (result.status) {
    case "ok":
      return Response.json({
        shop,
        accessToken: result.session.accessToken,
        expires: result.session.expires ? result.session.expires.toISOString() : null,
        scope: result.session.scope ?? null,
      });
    case "none":
      return Response.json({ error: "no_offline_session" }, { status: 404 });
    case "unavailable":
      // Not the shop's fault: the caller tries again later.
      console.error("[internal-offline-token] Shopify unavailable", { shop });
      return Response.json({ error: "unavailable" }, { status: 503 });
    case "refused":
      // The refresh token is expired or was retired: only a new token exchange,
      // i.e. the merchant opening the app, can recover this shop.
      console.error("[internal-offline-token] refresh refused", { shop });
      return Response.json({ error: "reauth_required" }, { status: 409 });
  }
}

export const action = async ({ request }: ActionFunctionArgs) => {
  if (!hasInternalSecret(request)) {
    return new Response("Forbidden", { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as { shop?: unknown } | null;
  const shop = typeof body?.shop === "string" ? body.shop.trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)) {
    return Response.json({ error: "shop must be a *.myshopify.com domain" }, { status: 400 });
  }

  let pending = inFlight.get(shop);
  if (!pending) {
    pending = loadToken(shop).finally(() => inFlight.delete(shop));
    inFlight.set(shop, pending);
  }
  return (await pending).clone();
};
