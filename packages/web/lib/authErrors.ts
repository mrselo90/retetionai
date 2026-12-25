/**
 * Which `AuthErrors` text explains a failed sign-in, sign-up or password step.
 *
 * Supabase and our signup API answer in English, sometimes with a list of
 * invalid fields, so their text is never shown as is.
 */
export type AuthErrorKey =
  | 'invalidCredentials'
  | 'alreadyRegistered'
  | 'weakPassword'
  | 'samePassword'
  | 'invalidEmail'
  | 'businessName'
  | 'rateLimited'
  | 'linkExpired'
  | 'offline'
  | 'generic';

/** The rules the signup API applies (packages/api/src/schemas/auth.ts). */
export function isStrongPassword(password: string): boolean {
  return (
    password.length >= 8 &&
    password.length <= 100 &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    /[0-9]/.test(password)
  );
}

const FIELD_KEYS: Record<string, AuthErrorKey> = {
  email: 'invalidEmail',
  password: 'weakPassword',
  name: 'businessName',
};

export function authErrorKey(err: unknown): AuthErrorKey {
  const { code, name, status, message, details } = (
    typeof err === 'object' && err !== null ? err : { message: String(err) }
  ) as { code?: unknown; name?: unknown; status?: unknown; message?: unknown; details?: unknown };

  if (Array.isArray(details)) {
    for (const issue of details as Array<{ field?: string }>) {
      const key = FIELD_KEYS[issue?.field ?? ''];
      if (key) return key;
    }
  }

  const text = `${code ?? ''} ${name ?? ''} ${message ?? ''}`.toLowerCase();
  const has = (...parts: string[]) => parts.some((part) => text.includes(part));

  if (status === 429 || has('rate limit', 'rate_limit', 'too many')) return 'rateLimited';
  if (has('invalid_credentials', 'invalid login')) return 'invalidCredentials';
  if (has('already exists', 'already registered', 'already_exists', 'email_exists')) {
    return 'alreadyRegistered';
  }
  if (has('same_password', 'should be different')) return 'samePassword';
  if (has('weak_password', 'password should', 'password must')) return 'weakPassword';
  if (has('otp_expired', 'expired', 'session missing', 'sessionmissing', 'session_not_found')) {
    return 'linkExpired';
  }
  if (has('email_address_invalid', 'invalid email', 'validate email', 'invalid format')) {
    return 'invalidEmail';
  }
  if (has('failed to fetch', 'retryablefetch', 'could not reach', 'network', 'took longer')) {
    return 'offline';
  }
  return 'generic';
}

/** The error a sign-in or e-mail link came back with, in its query or its #hash. */
export function authLinkError(location: { search: string; hash: string }): string | null {
  for (const part of [location.search, location.hash.replace(/^#/, '')]) {
    const params = new URLSearchParams(part);
    const error = params.get('error_code') || params.get('error');
    if (error) return error;
  }
  return null;
}
