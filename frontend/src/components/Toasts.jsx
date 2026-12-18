import { useI18n } from '../i18n/context.js';

export default function Toasts({ items, onOpen }) {
  const { t } = useI18n();
  return (
    <div className="toasts">
      {items.map((x) => (
        <button key={x.id} className="toast" onClick={() => onOpen(x.conversationId)}>
          ⚠ {t('toast.urgent', { category: t(`category.${x.category}`), contact: x.contact })}
        </button>
      ))}
    </div>
  );
}
