import { useMemo, useState } from 'react';
import { useI18n } from '../i18n/context.js';
import { niceMax } from '../format.js';

/** One running total as a line over the period. Hover or arrow keys read a day; "Show table" lists the days with changes. */
export default function GrowthChart({ data, field, added, slot, label }) {
  const { t, locale } = useI18n();
  const [at, setAt] = useState(null);
  const [table, setTable] = useState(false);
  const fmt = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }), [locale]);
  const day = (d) => fmt.format(new Date(`${d}T00:00:00Z`));

  const last = data.length - 1;
  const top = niceMax(Math.max(...data.map((d) => d[field])));
  const x = (i) => (i / last) * 100;
  const y = (d) => 100 - (d[field] / top) * 100;
  const line = data.map((d, i) => `${i ? 'L' : 'M'} ${x(i)} ${y(d)}`).join(' ');
  const changed = data.filter((d) => d[added] > 0);
  const ticks = [top, top / 2, 0];
  const point = at == null ? null : data[at];

  function move(e) {
    const box = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(last, Math.round(((e.clientX - box.left) / box.width) * last))));
  }
  function key(e) {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setAt(Math.max(0, Math.min(last, (at ?? last) + step)));
  }

  return (
    <div className="viz growth">
      <div className="legend">
        <span>{t('brain.growth.help')}</span>
        <button className="link" onClick={() => setTable(!table)}>{table ? t('agent.chart') : t('agent.table')}</button>
      </div>
      {table ? (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>{t('agent.date')}</th><th>{t('brain.growth.added')}</th><th>{t('brain.growth.total')}</th></tr></thead>
            <tbody>
              {changed.length === 0 && <tr><td colSpan={3}>{t('brain.growth.none')}</td></tr>}
              {[...changed].reverse().map((d) => <tr key={d.date}><td>{day(d.date)}</td><td>+{d[added]}</td><td>{d[field]}</td></tr>)}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="growth-wrap">
          <div className="y-axis">{ticks.map((v) => <span key={v}>{v}</span>)}</div>
          <div className="growth-plot" tabIndex={0} role="img"
            aria-label={point ? `${day(point.date)}: ${label} ${point[field]}` : `${label}: ${data[0][field]} → ${data[last][field]}`}
            onMouseMove={move} onMouseLeave={() => setAt(null)} onFocus={() => setAt(last)} onBlur={() => setAt(null)} onKeyDown={key}>
            {ticks.map((v) => <div key={v} className="grid-line" style={{ bottom: `${(v / top) * 100}%` }} />)}
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <path className={`area a${slot}`} d={`${line} L 100 100 L 0 100 Z`} />
              <path className={`line l${slot}`} d={line} vectorEffect="non-scaling-stroke" />
            </svg>
            {point && <div className="crosshair" style={{ left: `${x(at)}%` }} />}
            <i className={`end-dot sw s${slot}`} style={{ left: `${x(at ?? last)}%`, top: `${y(point ?? data[last])}%` }} />
            {point && (
              <div className="tip" style={at > last / 2 ? { right: `calc(${100 - x(at)}% + 10px)` } : { left: `calc(${x(at)}% + 10px)` }}>
                <b>{day(point.date)}</b>
                <div>{t('brain.growth.total')}<span>{point[field]}</span></div>
                <div>{t('brain.growth.added')}<span>+{point[added]}</span></div>
              </div>
            )}
            <span className="x-label start">{day(data[0].date)}</span>
            <span className="x-label end">{day(data[last].date)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
