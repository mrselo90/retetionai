/**
 * CORS origin policy.
 *
 * Production reflects an Origin only on an exact match against ALLOWED_ORIGINS.
 * It used to also accept any origin *containing* "localhost" or "127.0.0.1",
 * which matched attacker hosts such as https://localhost.evil.com and, with
 * credentials allowed, let them read authenticated responses. Localhost origins
 * are a development-only allowance.
 */

export function parseAllowedOrigins(raw: string | undefined): string[] {
  return (raw || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

/**
 * The value for Access-Control-Allow-Origin, or null to omit the header.
 */
export function resolveCorsOrigin(
  origin: string | undefined,
  env: { NODE_ENV?: string; ALLOWED_ORIGINS?: string }
): string | null {
  if (env.NODE_ENV !== 'production') {
    // Development stays permissive: reflect any origin, '*' for tools without one.
    return origin || '*';
  }

  if (!origin) return null;
  return parseAllowedOrigins(env.ALLOWED_ORIGINS).includes(origin) ? origin : null;
}
