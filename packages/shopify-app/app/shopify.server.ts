import "@shopify/shopify-app-react-router/adapters/node";
import {
  AppDistribution,
  BillingInterval,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";
import { syncShopInstall } from "./platform.server";
import {
  DEFAULT_CAPPED_AMOUNT,
  GROWTH_MONTHLY_PLAN,
  GROWTH_YEARLY_PLAN,
  PRO_MONTHLY_PLAN,
  PRO_YEARLY_PLAN,
  STARTER_MONTHLY_PLAN,
  STARTER_YEARLY_PLAN,
  getUsageTerms,
} from "./services/planDefinitions";
import { syncShopAfterAuth } from "./services/billingUsage.server";
import { POLARIS_URL } from "./lib/polaris";
import { SHOPIFY_API_VERSION } from "./lib/shopifyApiVersion";

/** An error or a thrown Response, as one log line. */
function describeError(error: unknown) {
  if (error instanceof Response) return `HTTP ${error.status} ${error.statusText}`.trim();
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: SHOPIFY_API_VERSION,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.AppStore,
  billing: {
    [STARTER_MONTHLY_PLAN]: {
      lineItems: [
        {
          amount: 29,
          currencyCode: "USD",
          interval: BillingInterval.Every30Days,
        },
        {
          amount: DEFAULT_CAPPED_AMOUNT,
          currencyCode: "USD",
          interval: BillingInterval.Usage,
          terms: getUsageTerms(STARTER_MONTHLY_PLAN),
        },
      ],
    },
    [STARTER_YEARLY_PLAN]: {
      lineItems: [
        {
          amount: 290,
          currencyCode: "USD",
          interval: BillingInterval.Annual,
        },
        {
          amount: DEFAULT_CAPPED_AMOUNT,
          currencyCode: "USD",
          interval: BillingInterval.Usage,
          terms: getUsageTerms(STARTER_YEARLY_PLAN),
        },
      ],
    },
    [GROWTH_MONTHLY_PLAN]: {
      lineItems: [
        {
          amount: 69,
          currencyCode: "USD",
          interval: BillingInterval.Every30Days,
        },
        {
          amount: DEFAULT_CAPPED_AMOUNT,
          currencyCode: "USD",
          interval: BillingInterval.Usage,
          terms: getUsageTerms(GROWTH_MONTHLY_PLAN),
        },
      ],
    },
    [GROWTH_YEARLY_PLAN]: {
      lineItems: [
        {
          amount: 690,
          currencyCode: "USD",
          interval: BillingInterval.Annual,
        },
        {
          amount: DEFAULT_CAPPED_AMOUNT,
          currencyCode: "USD",
          interval: BillingInterval.Usage,
          terms: getUsageTerms(GROWTH_YEARLY_PLAN),
        },
      ],
    },
    [PRO_MONTHLY_PLAN]: {
      lineItems: [
        {
          amount: 169,
          currencyCode: "USD",
          interval: BillingInterval.Every30Days,
        },
        {
          amount: DEFAULT_CAPPED_AMOUNT,
          currencyCode: "USD",
          interval: BillingInterval.Usage,
          terms: getUsageTerms(PRO_MONTHLY_PLAN),
        },
      ],
    },
    [PRO_YEARLY_PLAN]: {
      lineItems: [
        {
          amount: 1690,
          currencyCode: "USD",
          interval: BillingInterval.Annual,
        },
        {
          amount: DEFAULT_CAPPED_AMOUNT,
          currencyCode: "USD",
          interval: BillingInterval.Usage,
          terms: getUsageTerms(PRO_YEARLY_PLAN),
        },
      ],
    },
  },
  hooks: {
    // Runs inside the first authenticated request after install (token
    // exchange). If it throws, the library answers that request with a bare 500
    // and logs nothing: a new store's first screen failed that way on
    // 2026-12-08. Both steps are logged and skipped instead; /app/bootstrap
    // runs install-sync again when the platform doesn't know the store yet.
    afterAuth: async ({ session }) => {
      await syncShopAfterAuth(session.shop).catch((error: unknown) => {
        console.error('[after-auth] shop record failed', session.shop, describeError(error));
      });
      await syncShopInstall(session).catch((error: unknown) => {
        console.error('[after-auth] install sync failed', session.shop, describeError(error));
      });
    },
  },
  future: {
    expiringOfflineAccessTokens: true,
  },
  // Same URL as AppProvider, so the preload Link header and the script match.
  polarisUrl: POLARIS_URL,
});

export default shopify;
export {
  STARTER_MONTHLY_PLAN,
  STARTER_YEARLY_PLAN,
  GROWTH_MONTHLY_PLAN,
  GROWTH_YEARLY_PLAN,
  PRO_MONTHLY_PLAN,
  PRO_YEARLY_PLAN,
};
export const apiVersion = SHOPIFY_API_VERSION;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
