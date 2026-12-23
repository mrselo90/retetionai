import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate, unauthenticated } from "../shopify.server";
import { getOptInStatus, saveCustomerPhone, subscribeToWhatsApp } from "../lib/whatsappOptIn.server";

/**
 * Called by the Thank you page extension (extensions/whatsapp-optin) with the
 * checkout session token. GET: can this order's customer opt in, and are they
 * already subscribed? POST: record the WhatsApp opt-in in Shopify.
 * authenticate.public.checkout verifies the token and answers CORS preflights.
 */

const shopFromToken = (dest: unknown) => String(dest || "").replace(/^https?:\/\//, "").replace(/\/$/, "");

function readParams(url: URL, body?: Record<string, unknown>) {
  return {
    orderId: String(body?.orderId ?? url.searchParams.get("orderId") ?? ""),
    checkoutToken: String(body?.checkoutToken ?? url.searchParams.get("checkoutToken") ?? ""),
  };
}

/**
 * The shop's offline Admin client. When it can't be had (app uninstalled, no
 * offline session, token refresh failed) the extension gets a CORS-readable
 * 503 instead of an uncaught error it can't read.
 */
async function adminFor(shop: string, cors: (response: Response) => Response) {
  try {
    const { admin } = await unauthenticated.admin(shop);
    return { admin, failure: null };
  } catch (error) {
    if (error instanceof Response) {
      console.warn(`[whatsapp-optin] ${shop} has no usable offline session (${error.status})`);
    } else {
      console.error(`[whatsapp-optin] ${shop} offline session failed:`, error);
    }
    return {
      admin: null,
      failure: cors(Response.json({ ok: false, eligible: false, reason: "unavailable" }, { status: 503 })),
    };
  }
}

async function authenticateCheckout(request: Request) {
  try {
    return await authenticate.public.checkout(request);
  } catch (error) {
    // Preflights end here with a 204; anything 4xx is a token the extension sent and we refused.
    if (error instanceof Response && error.status >= 400) {
      console.info(`[whatsapp-optin] ${request.method} refused with ${error.status}`);
    }
    throw error;
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { sessionToken, cors } = await authenticateCheckout(request);
  const shop = shopFromToken(sessionToken.dest);
  const { admin, failure } = await adminFor(shop, cors);
  if (!admin) return failure;
  const status = await getOptInStatus(admin, readParams(new URL(request.url)));
  // The extension hides itself when not eligible, so this is the only trace of why.
  if (!status.eligible) console.info(`[whatsapp-optin] ${shop} not eligible: ${status.reason}`);
  return cors(
    Response.json(
      status.eligible
        ? { eligible: true, subscribed: status.state === "SUBSCRIBED" }
        : { eligible: false, reason: status.reason }
    )
  );
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { sessionToken, cors } = await authenticateCheckout(request);
  if (request.method !== "POST") return cors(new Response(null, { status: 405 }));

  const shop = shopFromToken(sessionToken.dest);
  const { admin, failure } = await adminFor(shop, cors);
  if (!admin) return failure;
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const status = await getOptInStatus(admin, readParams(new URL(request.url), body));
  if (!status.eligible) {
    console.info(`[whatsapp-optin] ${shop} opt-in refused: ${status.reason}`);
    return cors(Response.json({ ok: false, reason: status.reason }, { status: 409 }));
  }
  if (status.state === "SUBSCRIBED") return cors(Response.json({ ok: true, subscribed: true }));

  const saved = status.phoneToSave
    ? await saveCustomerPhone(admin, status.customerId, status.phoneToSave)
    : { ok: true as const };
  const result = saved.ok ? await subscribeToWhatsApp(admin, status.customerId) : saved;
  if (!result.ok) {
    console.error(`[whatsapp-optin] Shopify rejected the opt-in for ${shop}: ${result.errors.join("; ")}`);
    return cors(Response.json({ ok: false, reason: "rejected" }, { status: 422 }));
  }
  return cors(Response.json({ ok: true, subscribed: true }));
};
