"use client";

import { useEffect } from "react";
import { useLocation } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import {
  type AppBridgeWithIdToken,
  getFreshToken,
  installAuthedFetch,
  uninstallAuthedFetch,
} from "../lib/sessionToken.client";

// Failures here are only logged (every platform call fetches its own fresh
// token), so the check does not need to run often. It used to post every 45s
// plus on each navigation and focus, a platform call each time per open tab.
const SESSION_TOKEN_HEARTBEAT_MS = 5 * 60_000;
// A navigation or focus right after a successful check skips the next one.
const SESSION_TOKEN_FRESH_MS = 30_000;
let lastSoftFailureLogAt = 0;
let lastVerifiedAt = 0;

async function verifyEmbeddedSessionToken(
  pathname: string,
  search: string,
  sessionToken: string,
) {
  const headers: Record<string, string> = {
    "X-Requested-With": "XMLHttpRequest",
    "Content-Type": "application/json",
    Authorization: `Bearer ${sessionToken}`,
  };

  return window.fetch(`/app/session-token${search}`, {
    method: "POST",
    headers,
    cache: "no-store",
    credentials: "same-origin",
    body: JSON.stringify({ pathname }),
  });
}

async function assertEmbeddedSessionToken(
  pathname: string,
  search: string,
  shopify: AppBridgeWithIdToken,
) {
  const sessionToken = await getFreshToken(shopify);
  const response = await verifyEmbeddedSessionToken(pathname, search, sessionToken);
  if (response.ok || response.status === 202) {
    lastVerifiedAt = Date.now();
    return;
  }

  // Keep embedded app stable during short-lived install/bootstrap races.
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    const now = Date.now();
    if (now - lastSoftFailureLogAt > 30_000) {
      lastSoftFailureLogAt = now;
      console.warn("[shopify-auth] session token verification pending", {
        status: response.status,
        pathname,
      });
    }
    return;
  }

  throw new Error(`Embedded session token verification failed with ${response.status}`);
}

export function EmbeddedSessionTokenBoundary() {
  const shopify = useAppBridge() as AppBridgeWithIdToken;
  const location = useLocation();

  useEffect(() => {
    installAuthedFetch(shopify);

    return () => {
      uninstallAuthedFetch();
    };
  }, [shopify]);

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;

    const runVerification = () => {
      if (cancelled || inFlight) return;
      if (Date.now() - lastVerifiedAt < SESSION_TOKEN_FRESH_MS) return;
      inFlight = true;

      void assertEmbeddedSessionToken(
        location.pathname,
        location.search,
        shopify,
      )
        .catch((error) => {
          if (!cancelled) {
            console.error(error);
          }
        })
        .finally(() => {
          inFlight = false;
        });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        runVerification();
      }
    };

    runVerification();

    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") runVerification();
    }, SESSION_TOKEN_HEARTBEAT_MS);
    window.addEventListener("focus", runVerification);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", runVerification);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [location.pathname, location.search, shopify]);

  return null;
}
