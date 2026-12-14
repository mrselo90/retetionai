import { timingSafeEqual } from "node:crypto";

/**
 * Internal-secret check shared by the /internal/* routes and the health probe.
 *
 * Constant-time: `includes()`/`===` stop at the first differing byte and leak
 * how much of a guess was right. timingSafeEqual throws on unequal lengths, so
 * the length (not secret) is checked first. Every candidate is compared.
 */
export function configuredInternalSecrets(): string[] {
  return [
    process.env.PLATFORM_INTERNAL_SECRET?.trim(),
    process.env.INTERNAL_SERVICE_SECRET?.trim(),
  ].filter((value): value is string => Boolean(value));
}

export function hasInternalSecret(request: Request): boolean {
  const provided = request.headers.get("X-Internal-Secret")?.trim() || "";
  if (!provided) return false;

  const a = Buffer.from(provided);
  let matched = false;
  for (const candidate of configuredInternalSecrets()) {
    const b = Buffer.from(candidate);
    if (a.length === b.length && timingSafeEqual(a, b)) matched = true;
  }
  return matched;
}

/** Throws a 500 when no secret is configured and a 403 when it does not match. */
export function assertInternalSecret(request: Request): void {
  if (configuredInternalSecrets().length === 0) {
    throw new Response("Internal auth is not configured", { status: 500 });
  }
  if (!hasInternalSecret(request)) {
    throw new Response("Forbidden", { status: 403 });
  }
}
