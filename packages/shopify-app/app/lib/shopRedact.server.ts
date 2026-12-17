import type { PrismaClient } from "@prisma/client";

type ShopRedactDb = Pick<
  PrismaClient,
  | "$transaction"
  | "bulkDraftItem"
  | "bulkDraftJob"
  | "usageEventReceipt"
  | "webhookReceipt"
  | "product"
  | "usageTracker"
  | "shop"
  | "session"
>;

/**
 * shop/redact (48h after uninstall): removes what the Shopify app itself keeps
 * about the store. The schema cascades every child from Shop, but BulkDraftJob
 * was added by `prisma db push` and not through a migration, so each table is
 * deleted explicitly, children first, in one transaction. Every step is a
 * deleteMany, so a redelivered webhook finds nothing and succeeds.
 */
export async function redactShopLocalData(db: ShopRedactDb, shopDomain: string) {
  const byShop = { shop: { shopDomain } };
  await db.$transaction([
    db.bulkDraftItem.deleteMany({ where: { job: byShop } }),
    db.bulkDraftJob.deleteMany({ where: { OR: [byShop, { shopDomain }] } }),
    db.usageEventReceipt.deleteMany({ where: byShop }),
    db.webhookReceipt.deleteMany({ where: byShop }),
    db.product.deleteMany({ where: byShop }),
    db.usageTracker.deleteMany({ where: byShop }),
    db.shop.deleteMany({ where: { shopDomain } }),
    // Sessions hold the access token, staff names and email.
    db.session.deleteMany({ where: { shop: shopDomain } }),
  ]);
}
