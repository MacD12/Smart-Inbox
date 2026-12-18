import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';
import { BrainSummary } from './Brain.jsx';

export default function Dashboard({ tick, onOpen, onOpenBrain }) {
  const { t, timeAgo } = useI18n();
  const [s, setS] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api('/stats').then(setS).catch((e) => setError(e.message)); }, [tick]);
  if (error) return <p className="error">{error}</p>;
  if (!s) return <p className="muted">{t('common.loading')}</p>;

  const auto = s.sentBy.ai_auto || 0;
  const human = (s.sentBy.ai_approved || 0) + (s.sentBy.human || 0);
  const autoShare = auto + human ? Math.round((auto / (auto + human)) * 100) : 0;
  const maxCat = Math.max(1, ...s.byCategory.map((c) => c.n));

  return (
    <div>
      <h2>{t('dashboard.title')}</h2>
      <BrainSummary tick={tick} onOpen={onOpenBrain} />
      <div className="kpis">
        <div className="kpi warn"><b>{s.awaitingApproval}</b><span>{t('dashboard.kpi.awaiting')}</span></div>
        <div className="kpi"><b>{auto}</b><span>{t('dashboard.kpi.auto')}</span></div>
        <div className="kpi"><b>{autoShare}%</b><span>{t('dashboard.kpi.autoShare')}</span></div>
        <div className="kpi"><b>{s.avgFirstResponseMinutes ?? '–'}{s.avgFirstResponseMinutes != null && <small> {t('dashboard.kpi.minutes')}</small>}</b><span>{t('dashboard.kpi.avgResponse')}</span></div>
        <div className="kpi"><b>{s.openTasks}</b><span>{t('dashboard.kpi.openTasks')}</span></div>
      </div>
      <div className="grid2">
        <section className="card">
          <h3>{t('dashboard.byType')}</h3>
          {s.byCategory.length === 0 && <p className="muted">{t('dashboard.empty')}</p>}
          {s.byCategory.map((c) => (
            <div className="bar-row" key={c._id}>
              <span>{t(`category.${c._id}`)}</span>
              <div className="bar"><div className={`fill cat-${c._id}`} style={{ width: `${(c.n / maxCat) * 100}%` }} /></div>
              <b>{c.n}</b>
            </div>
          ))}
          <h3 style={{ marginTop: 24 }}>{t('dashboard.byChannel')}</h3>
          <p>{t('channel.email')}: <b>{s.byChannel.email || 0}</b> · {t('channel.whatsapp')}: <b>{s.byChannel.whatsapp || 0}</b></p>
        </section>
        <section className="card">
          <h3>{t('dashboard.recent')}</h3>
          <ul className="activity">
            {s.recentActivity.map((a) => (
              <li key={a._id}>
                <button className="link" disabled={!a.conversation} onClick={() => onOpen(a.conversation)}>{t(`action.${a.action}`)}</button>
                {a.details?.reason && <span className="muted"> · {a.details.reason}</span>}
                <span className="muted right">{timeAgo(a.createdAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
