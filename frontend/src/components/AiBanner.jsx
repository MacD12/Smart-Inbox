import { useEffect, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';
import { usd } from '../format.js';

const CHECK_MS = 5 * 60_000; // a new day or month opens the budget again without any event

/** Red: Claude is stopped (budget used up, no credit, bad key). Yellow: more than 80% of a budget is used. */
export default function AiBanner({ tick, onNavigate }) {
  const { t, locale } = useI18n();
  const [s, setS] = useState(null);
  useEffect(() => {
    const load = () => api('/agent/status').then(setS).catch(() => {}); // the pages show connection problems
    load();
    const timer = setInterval(load, CHECK_MS);
    return () => clearInterval(timer);
  }, [tick]);

  const stop = s?.stop;
  const budget = stop?.kind === 'budget' ? stop : s?.warning;
  if (!stop && !budget) return null;
  const amounts = budget && { usd: usd(budget.usd, locale), budget: usd(budget.budget, locale) };
  const time = (at) => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(new Date(at));

  return (
    <div className={`ai-banner ${stop ? 'stop' : 'warning'}`} role={stop ? 'alert' : 'status'}>
      <TriangleAlert size={20} aria-hidden="true" />
      <div>
        <b>{stop?.kind === 'account' ? t(`guard.${stop.code}`) : t(`guard.${stop ? 'stop' : 'warning'}.${budget.period}`, amounts)}</b>
        {stop?.kind === 'account' && stop.detail && <p>{t('guard.says', { detail: stop.detail })}</p>}
        {stop ? (
          <p>{t('guard.drafts')} {stop.kind === 'account' ? t('guard.probe', { time: time(stop.nextProbeAt) }) : t(`guard.again.${stop.period}`)}</p>
        ) : s.hasSecond && <p>{t('guard.second')}</p>}
      </div>
      <button onClick={() => onNavigate(stop?.kind === 'account' ? 'channels' : 'settings')}>{t(stop?.kind === 'account' ? 'guard.connections' : 'guard.change')}</button>
    </div>
  );
}
