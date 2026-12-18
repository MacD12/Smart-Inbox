import { useI18n } from '../i18n/context.js';

export function ChannelPill({ channel }) {
  const { t } = useI18n();
  return <span className={`pill ch-${channel}`}>{t(`channel.${channel === 'whatsapp' ? 'whatsapp' : 'email'}`)}</span>;
}
export function CategoryPill({ category }) {
  const { t } = useI18n();
  return <span className={`pill cat-${category}`}>{t(`category.${category}`)}</span>;
}
export function StatusPill({ status }) {
  const { t } = useI18n();
  return <span className={`pill st-${status}`}>{t(`status.${status}`)}</span>;
}
export function UrgencyDot({ urgency }) {
  const { t } = useI18n();
  return urgency === 'high' ? <span className="urgent" title={t('tasks.urgent')}>●</span> : null;
}
