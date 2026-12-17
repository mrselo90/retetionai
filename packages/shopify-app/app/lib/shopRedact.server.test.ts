import { describe, expect, it, vi } from "vitest";
import { redactShopLocalData } from "./shopRedact.server";

function fakeDb() {
  const calls: Array<{ model: string; args: unknown }> = [];
  const model = (name: string) => ({
    deleteMany: (args: unknown) => {
      calls.push({ model: name, args });
      return { model: name, args };
    },
  });
  const db = {
    $transaction: vi.fn(async (ops: unknown[]) => ops),
    bulkDraftItem: model("bulkDraftItem"),
    bulkDraftJob: model("bulkDraftJob"),
    usageEventReceipt: model("usageEventReceipt"),
    webhookReceipt: model("webhookReceipt"),
    product: model("product"),
    usageTracker: model("usageTracker"),
    shop: model("shop"),
    session: model("session"),
  };
  return { db, calls };
}

describe("redactShopLocalData", () => {
  it("deletes every shop table, children first, and the sessions, in one transaction", async () => {
    const { db, calls } = fakeDb();
    await redactShopLocalData(db as never, "demo.myshopify.com");

    expect(db.$transaction).toHaveBeenCalledTimes(1);
    const order = calls.map((call) => call.model);
    expect(order).toEqual([
      "bulkDraftItem",
      "bulkDraftJob",
      "usageEventReceipt",
      "webhookReceipt",
      "product",
      "usageTracker",
      "shop",
      "session",
    ]);
    expect(calls.find((c) => c.model === "shop")?.args).toEqual({
      where: { shopDomain: "demo.myshopify.com" },
    });
    expect(calls.find((c) => c.model === "session")?.args).toEqual({
      where: { shop: "demo.myshopify.com" },
    });
  });
});
