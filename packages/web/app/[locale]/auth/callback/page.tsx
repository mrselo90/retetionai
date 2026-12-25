'use client';

import { useEffect } from 'react';
import { useRouter } from '@/i18n/routing';
import { supabase } from '@/lib/supabase';
import { authLinkError } from '@/lib/authErrors';
import { useTranslations } from 'next-intl';

/** Exchanging the code takes a second or two; past this there is no session coming. */
const SESSION_WAIT_MS = 10_000;

export default function AuthCallbackPage() {
  const t = useTranslations('AuthCallback');
  const router = useRouter();

  useEffect(() => {
    // The Supabase client (lib/supabase.ts) reads the code or token from the URL
    // by itself; this page waits for the session. A link that expired or was
    // already used never gets one, so waiting has an end.
    let done = false;
    const finish = (path: string) => {
      if (done) return;
      done = true;
      router.replace(path);
    };
    const fail = (error: string) => finish(`/login?error=${encodeURIComponent(error)}`);

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) finish('/dashboard');
    });
    const timer = window.setTimeout(() => fail('otp_expired'), SESSION_WAIT_MS);

    const linkError = authLinkError(window.location);
    if (linkError) {
      fail(linkError);
    } else {
      void supabase.auth.getSession().then(({ data: { session }, error }) => {
        if (session) finish('/dashboard');
        else if (error) {
          console.error('Auth callback error:', error);
          fail(error.code || error.name);
        }
      });
    }

    return () => {
      done = true;
      window.clearTimeout(timer);
      subscription.unsubscribe();
    };
  }, [router]);

  return (
    <div
      className="r-app"
      style={{ alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 16 }}
      role="status"
      aria-live="polite"
    >
      <span
        aria-hidden="true"
        style={{
          width: 32,
          height: 32,
          border: '2px solid var(--r-border)',
          borderTopColor: 'var(--r-brand)',
          borderRadius: '50%',
          animation: 'spin 0.8s linear infinite',
        }}
      />
      <p className="r-hint">{t('loggingIn')}</p>
    </div>
  );
}
