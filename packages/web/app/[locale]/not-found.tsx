import { useTranslations } from 'next-intl';
import { NotFoundMessage } from '@/components/site/NotFoundMessage';

export default function NotFound() {
  const t = useTranslations('NotFound');
  return (
    <NotFoundMessage
      title={t('title')}
      body={t('body')}
      home={t('home')}
      dashboard={t('dashboard')}
    />
  );
}
