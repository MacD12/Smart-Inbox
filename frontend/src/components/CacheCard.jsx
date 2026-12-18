import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';
import { tipPosition, usd } from '../format.js';

const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
const STATE = { pays: 'good', costs: 'bad', few: 'idle', noPrice: 'idle' };

/** Prompt cache: how much of what Claude reads comes from its cache each day, and does the cache pay for itself? */
export default function CacheCard({ days, tick }) {
  const { t, locale } = useI18n();
  const [c, setC] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api(`/agent/cache?days=${days}`).then((r) => { setC(r); setError(''); }).catch((e) => setError(e.message));
  }, [days, tick]);

  return (
    <div className="card cache">
      <h3>{t('cache.title')}</h3>
      <p className="muted small">{t('cache.help')}</p>
      {error ? <p className="error">{error}</p> : !c ? <p className="muted">{t('common.loading')}</p> : !c.calls ? <p className="muted">{t('cache.empty')}</p> : (
        <>
          <div className="cache-total">
            <div><b>{pct(c.hitRate)}</b><span>{t('cache.total', { n: c.calls })}</span></div>
            <div><b>{usd(Math.abs(c.savedUsd), locale)}</b><span>{t(c.savedUsd < 0 ? 'cache.lost' : 'cache.saved')}</span></div>
          </div>
          <Daily daily={c.daily} />
          <div className="table-wrap cache-models">
            <table className="data">
              <thead>
                <tr>
                  <th>{t('cache.model')}</th><th>{t('cache.verdict')}</th><th>{t('cache.calls')}</th><th>{t('cache.rate')}</th>
                  <th>{t('cache.soon', { ttl: t(`cache.ttl.${c.ttl}`) })}</th><th>{t('cache.needed')}</th>
                </tr>
              </thead>
              <tbody>
                {c.models.map((m) => (
                  <tr key={m.model}>
                    <td>{m.model} <small className="muted">{t(`cache.role.${m.role}`)}{m.role !== 'other' && ` · ${t(m.on ? 'cache.on' : 'cache.off')}`}</small></td>
                    <td><span className={`state ${STATE[m.verdict]}`}>{t(`cache.verdict.${m.verdict}`, { n: c.minCalls })}</span></td>
                    <td>{m.calls}</td><td>{pct(m.hitRate)}</td><td>{pct(m.soonRate)}</td><td>{pct(m.neededRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">{t('cache.tableHelp')}</p>
        </>
      )}
    </div>
  );
}

/** One column per day, 0 to 100%. A day without calls stays empty and says so: that is not 0%. */
function Daily({ daily }) {
  const { t, locale } = useI18n();
  const [hover, setHover] = useState(null);
  const [table, setTable] = useState(false);
  const fmt = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }), [locale]);
  const num = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const label = (d) => fmt.format(new Date(`${d}T00:00:00Z`));
  const labelEvery = Math.ceil(daily.length / 7);
  const day = hover == null ? null : daily[hover];

  return (
    <div className="viz">
      <div className="legend">
        <span>{t('cache.chart')}</span>
        <button className="link" onClick={() => setTable(!table)}>{table ? t('agent.chart') : t('agent.table')}</button>
      </div>
      {table ? (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>{t('agent.date')}</th><th>{t('cache.rate')}</th><th>{t('cache.read')}</th><th>{t('cache.input')}</th><th>{t('cache.calls')}</th></tr></thead>
            <tbody>
              {daily.filter((d) => d.calls).reverse().map((d) => (
                <tr key={d.date}><td>{label(d.date)}</td><td>{pct(d.hitRate)}</td><td>{num.format(d.read)}</td><td>{num.format(d.input)}</td><td>{d.calls}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="cols-wrap">
          <div className="y-axis"><span>100%</span><span>50%</span><span>0%</span></div>
          <div className="cols" onMouseLeave={() => setHover(null)}>
            {[100, 50].map((v) => <div key={v} className="grid-line" style={{ bottom: `${v}%` }} />)}
            {daily.map((d, i) => (
              <div key={d.date} className="col" tabIndex={0} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                aria-label={`${label(d.date)}: ${d.calls ? pct(d.hitRate) : t('cache.noCalls')}`}>
                {d.calls > 0 && <div className="stack" style={{ height: `${d.hitRate * 100}%` }}><div className="seg s1" style={{ flexGrow: 1 }} /></div>}
                {i % labelEvery === 0 && <span className="x">{label(d.date)}</span>}
              </div>
            ))}
            {day && (
              <div className="tip" style={tipPosition(hover, daily.length)}>
                <b>{label(day.date)}</b>
                {day.calls === 0 ? <div>{t('cache.noCalls')}</div> : (
                  <>
                    <div><i className="sw s1" />{t('cache.rate')}<span>{pct(day.hitRate)}</span></div>
                    <div>{t('cache.read')}<span>{num.format(day.read)}</span></div>
                    <div>{t('cache.input')}<span>{num.format(day.input)}</span></div>
                    <div>{t('cache.calls')}<span>{day.calls}</span></div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
