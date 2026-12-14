/**
 * Constant-time secret comparison.
 *
 * `===` and Array#includes stop at the first differing byte, so response time
 * leaks how much of a guessed secret was right. timingSafeEqual throws on
 * unequal lengths, hence the length check first (length alone is not secret).
 */

import crypto from 'crypto';

export function safeEqual(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** True when `provided` equals any of `expected`; every candidate is compared. */
export function matchesAnySecret(provided: string, expected: readonly string[]): boolean {
  let matched = false;
  for (const candidate of expected) {
    if (safeEqual(provided, candidate)) matched = true;
  }
  return matched;
}
