'use client';

import { useTranslations } from 'next-intl';
import { Button, EmptyState } from '@/components/recete';

/**
 * Shown in place of a settings form whose saved values could not be loaded.
 * An empty form there is dangerous: saving it overwrites what the merchant has.
 */
export function LoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('Common');
  return (
    <div className="r-card" style={{ maxWidth: 760 }} role="alert">
      <EmptyState
        title={t('loadErrorTitle')}
        body={t('loadErrorBody')}
        action={
          <Button variant="secondary" onClick={onRetry}>
            {t('retry')}
          </Button>
        }
      />
    </div>
  );
}
