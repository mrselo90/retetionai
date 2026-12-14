import type { LoaderFunctionArgs } from "react-router";
import { getPlanSnapshotByDomain } from "../services/planService.server";
import { assertInternalSecret } from "../lib/internalSecret.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  assertInternalSecret(request);

  const url = new URL(request.url);
  const shop = url.searchParams.get("shop")?.trim();
  if (!shop) {
    return Response.json({ error: "shop is required" }, { status: 400 });
  }

  const plan = await getPlanSnapshotByDomain(shop);
  return Response.json({ plan });
};
