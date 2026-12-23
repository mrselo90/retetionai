import { Session } from "@shopify/shopify-app-react-router/server";
import { sessionStorage } from "../shopify.server";
import { SHOPIFY_API_VERSION } from "./shopifyApiVersion";

/** As the library does: a token this close to expiry is refreshed first. */
const REFRESH_MARGIN_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;

export type OfflineSessionResult =
  | { status: "ok"; session: Session }
  /** The app has no session for the shop: never opened, or uninstalled. */
  | { status: "none" }
  /** Shopify refused the refresh token: only the merchant opening the app helps. */
  | { status: "refused" }
  /** Shopify could not be reached: says nothing about the shop. Try again later. */
  | { status: "unavailable" };

/**
 * The shop's offline session with a live token.
 *
 * unauthenticated.admin() does the same, but its refresh throws one and the
 * same bare 500 for a refused token and for a network error. Callers have to
 * tell them apart: one means the store is gone, the other nothing at all.
 */
export async function loadOfflineSession(shop: string): Promise<OfflineSessionResult> {
  const session = await sessionStorage.loadSession(`offline_${shop}`);
  if (!session?.accessToken) return { status: "none" };
  if (!session.expires || session.expires.getTime() - Date.now() > REFRESH_MARGIN_MS) {
    return { status: "ok", session };
  }
  if (!session.refreshToken) return { status: "refused" };

  let response: Response;
  let token: {
    access_token?: string;
    scope?: string;
    expires_in?: number;
    refresh_token?: string;
    refresh_token_expires_in?: number;
  };
  try {
    response = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: process.env.SHOPIFY_API_KEY || "",
        client_secret: process.env.SHOPIFY_API_SECRET || "",
        grant_type: "refresh_token",
        refresh_token: session.refreshToken,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 429 || response.status >= 500) return { status: "unavailable" };
    if (!response.ok) {
      // Another request may have rotated this refresh token a moment ago.
      const latest = await sessionStorage.loadSession(session.id);
      return latest?.accessToken && latest.accessToken !== session.accessToken
        ? { status: "ok", session: latest }
        : { status: "refused" };
    }
    token = await response.json();
  } catch {
    return { status: "unavailable" };
  }
  if (!token.access_token) return { status: "unavailable" };

  const inSeconds = (seconds?: number) => (seconds ? new Date(Date.now() + seconds * 1000) : undefined);
  const refreshed = new Session({
    ...session.toObject(),
    accessToken: token.access_token,
    scope: token.scope ?? session.scope,
    expires: inSeconds(token.expires_in),
    refreshToken: token.refresh_token ?? session.refreshToken,
    refreshTokenExpires: inSeconds(token.refresh_token_expires_in) ?? session.refreshTokenExpires,
  });
  await sessionStorage.storeSession(refreshed);
  return { status: "ok", session: refreshed };
}

/**
 * Whether the app is installed on the shop right now. Uninstalling kills the
 * token, so one that still works belongs to a later install. Throws when
 * Shopify can't be asked: the caller must not guess.
 */
export async function isAppInstalled(shop: string): Promise<boolean> {
  const result = await loadOfflineSession(shop);
  if (result.status === "unavailable") throw new Error(`Shopify unavailable while checking ${shop}`);
  if (result.status !== "ok") return false;

  const response = await fetch(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": result.session.accessToken || "",
    },
    body: JSON.stringify({ query: "query InstalledCheck { currentAppInstallation { id } }" }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 429 || response.status >= 500) {
    throw new Error(`Shopify answered ${response.status} while checking ${shop}`);
  }
  if (!response.ok) return false; // 401 revoked; 402, 404, 423: the store is closed.
  const body = (await response.json()) as { data?: { currentAppInstallation?: { id?: string } | null } };
  if (body.data?.currentAppInstallation?.id) return true;
  throw new Error(`Shopify gave no answer while checking ${shop}`);
}
