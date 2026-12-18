import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';
import { niceMax, niceMaxUsd, tipPosition, usd } from '../format.js';

const ROUTES = ['claude', 'claude_escalated', 'local', 'fallback', 'skipped']; // fixed order = fixed colour slot (--s1..--s5)

/** Who answered the messages each day, what it cost, and how much of this month's budget is used. */
export default function WorkloadCard({ days, tick }) {
  const { t, locale } = useI18n();
  const [w, setW] = useState(null);
  const [error, setError] = useState('');
  const [table, setTable] = useState(false);
  useEffect(() => {
    api(`/agent/workload?days=${days}`).then((r) => { setW(r); setError(''); }).catch((e) => setError(e.message));
  }, [days, tick]);
  const fmt = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }), [locale]);
  const label = (d) => fmt.format(new Date(`${d}T00:00:00Z`));
  const money = (n) => (n == null ? '—' : usd(n, locale));

  if (!w) return <div className="card workload"><h3>{t('work.title')}</h3><p className={error ? 'error' : 'muted'}>{error || t('common.loading')}</p></div>;
  const month = w.periods.find((p) => p.period === 'month');
  const { totals } = w;
  const free = totals.messages ? Math.round(((totals.skipped + totals.local) / totals.messages) * 100) : 0;

  return (
    <div className="card workload">
      <h3>{t('work.title')}</h3>
      <p className="muted small">{t('work.help')}</p>
      {error && <p className="error">{error}</p>}
      <div className="cache-total">
        <div><b>{money(totals.usdPerAnswer)}</b><span>{t('work.perAnswer')}</span></div>
        <div><b>{totals.answered}</b><span>{t('work.answered')}</span></div>
        <div><b>{free}%</b><span>{t('work.free')}</span></div>
      </div>
      <div className="budget">
        <span>{t('work.month', { usd: money(month.usd), budget: money(month.budget) })}</span>
        <span className="meter-track"><span className={`meter-fill ${month.share >= 1 ? 'stop' : month.share >= 0.8 ? 'warning' : ''}`} style={{ width: `${Math.min(100, month.share * 100)}%` }} /></span>
      </div>
      {!totals.messages && !totals.usd ? <p className="muted">{t('work.empty')}</p> : (
        <>
          <div className="viz">
            <div className="legend">
              {ROUTES.map((r, i) => <span key={r}><i className={`sw s${i + 1}`} />{t(`work.route.${r}`)}</span>)}
              <button className="link" onClick={() => setTable(!table)}>{t(table ? 'agent.chart' : 'agent.table')}</button>
            </div>
            {table ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>{t('agent.date')}</th>{ROUTES.map((r) => <th key={r}>{t(`work.route.${r}`)}</th>)}<th>{t('work.col.answered')}</th><th>{t('work.col.cost')}</th><th>{t('work.col.per')}</th></tr></thead>
                  <tbody>
                    {w.daily.filter((d) => d.messages || d.usd).reverse().map((d) => (
                      <tr key={d.date}><td>{label(d.date)}</td>{ROUTES.map((r) => <td key={r}>{d[r]}</td>)}<td>{d.answered}</td><td>{money(d.usd)}</td><td>{money(d.usdPerAnswer)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <>
                <h4>{t('work.messages')}</h4>
                <Columns daily={w.daily} label={label} top={niceMax(Math.max(...w.daily.map((d) => d.messages)))} show={(n) => n}
                  series={ROUTES.map((key, i) => ({ key, slot: i + 1, name: t(`work.route.${key}`) }))} />
                <h4>{t('work.cost')} <small className="muted">· {t('work.costHelp')}</small></h4>
                <Columns daily={w.daily} label={label} top={niceMaxUsd(Math.max(...w.daily.map((d) => d.usd)))} show={money} className="money"
                  series={[{ key: 'usd', slot: 1, name: t('work.col.cost') }]} more={[{ key: 'answered', name: t('work.col.answered'), show: (n) => n }, { key: 'usdPerAnswer', name: t('work.col.per'), show: money }]} />
              </>
            )}
          </div>
          {w.unknown > 0 && <p className="error small">{t('work.unknown', { n: w.unknown })}</p>}
        </>
      )}
    </div>
  );
}

/** One column per day; several series are stacked. more: extra lines for the tooltip. */
function Columns({ daily, label, series, top, show, more = [], className = '' }) {
  const [hover, setHover] = useState(null);
  const total = (d) => series.reduce((n, s) => n + d[s.key], 0);
  const labelEvery = Math.ceil(daily.length / 7);
  const day = hover == null ? null : daily[hover];
  return (
    <div className={`cols-wrap ${className}`}>
      <div className="y-axis">{[top, top / 2, 0].map((v) => <span key={v}>{show(v)}</span>)}</div>
      <div className="cols" onMouseLeave={() => setHover(null)}>
        {[100, 50].map((v) => <div key={v} className="grid-line" style={{ bottom: `${v}%` }} />)}
        {daily.map((d, i) => (
          <div key={d.date} className="col" tabIndex={0} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
            aria-label={`${label(d.date)}: ${[...series, ...more].map((s) => `${s.name} ${(s.show ?? show)(d[s.key])}`).join(', ')}`}>
            {total(d) > 0 && (
              <div className="stack" style={{ height: `${(total(d) / top) * 100}%` }}>
                {series.map((s) => d[s.key] > 0 && <div key={s.key} className={`seg s${s.slot}`} style={{ flexGrow: series.length > 1 ? d[s.key] : 1 }} />)}
              </div>
            )}
            {i % labelEvery === 0 && <span className="x">{label(d.date)}</span>}
          </div>
        ))}
        {day && (
          <div className="tip" style={tipPosition(hover, daily.length)}>
            <b>{label(day.date)}</b>
            {series.map((s) => <div key={s.key}><i className={`sw s${s.slot}`} />{s.name}<span>{show(day[s.key])}</span></div>)}
            {more.map((s) => <div key={s.key}>{s.name}<span>{s.show(day[s.key])}</span></div>)}
          </div>
        )}
      </div>
    </div>
  );
}
