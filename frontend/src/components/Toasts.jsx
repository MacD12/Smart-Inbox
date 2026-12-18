import { useI18n } from '../i18n/context.js';

export default function Toasts({ items, onOpen, onNavigate }) {
  const { t } = useI18n();
  const text = (x) => {
    if (x.kind === 'budget') return t(`toast.budget.${x.period}.${x.level}`);
    if (x.kind === 'account') return t(`guard.${x.code}`);
    return t('toast.urgent', { category: t(`category.${x.category}`), contact: x.contact });
  };
  const open = (x) => (x.kind ? onNavigate(x.kind === 'budget' ? 'settings' : 'channels') : onOpen(x.conversationId));
  return (
    <div className="toasts">
      {items.map((x) => (
        <button key={x.id} className="toast" onClick={() => open(x)}>
          ⚠ {text(x)}
        </button>
      ))}
    </div>
  );
}
