import { useTranslations } from 'next-intl';

type StatusGroup = 'order' | 'consent' | 'conversation' | 'feedback';

/**
 * The merchant's words for a stored status ("delivered", "opt_in"). A status
 * with no translation yet is shown as stored rather than as a missing key.
 */
export function useStatusLabel(): (group: StatusGroup, status: string) => string {
  const t = useTranslations('Status');
  return (group, status) => {
    const key = `${group}.${status}`;
    return t.has(key) ? t(key) : status;
  };
}
