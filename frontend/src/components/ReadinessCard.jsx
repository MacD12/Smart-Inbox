import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';
import { CategoryPill } from './Pills.jsx';

const pct = (x) => (x == null ? '—' : `${Math.floor(x * 100)}%`); // 94.9% is not 95%: the limit counts

/** The system's own brain next to Claude: how often do they agree, per message type and language? */
export default function ReadinessCard({ tick }) {
  const { t, languageName } = useI18n();
  const [r, setR] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api('/agent/readiness').then((x) => { setR(x); setError(''); }).catch((e) => setError(e.message)); }, [tick]);
  const state = (row) => (row.never ? ['idle', t('ready.state.never')]
    : row.ready ? ['good', t('ready.state.ready')]
      : row.samples < r.minSamples ? ['idle', t('ready.state.more', { n: r.minSamples - row.samples })]
        : ['bad', t('ready.state.low')]);

  return (
    <div className="card readiness">
      <h3>{t('ready.heading')}</h3>
      {error ? <p className="error">{error}</p> : !r ? <p className="muted">{t('common.loading')}</p> : (
        <>
          <p className="muted small">{t('ready.help', { days: r.days })}</p>
          {!r.claude ? <p className="muted">{t('ready.noClaude')}</p> : r.mode === 'off' && <p className="muted">{t('ready.off')}</p>}
          {r.rows.length === 0 ? r.claude && r.mode !== 'off' && <p className="muted">{t('ready.empty')}</p> : (
            <>
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>{t('ready.type')}</th><th>{t('ready.state')}</th><th>{t('ready.language')}</th><th>{t('ready.samples')}</th><th>{t('ready.agreement')}</th><th>{t('ready.edited')}</th></tr></thead>
                  <tbody>
                    {r.rows.map((row) => {
                      const [color, label] = state(row);
                      return (
                        <tr key={row.key}>
                          <td><CategoryPill category={row.category} /></td>
                          <td><span className={`state ${color}`}>{label}</span>{row.ticked && <small className="muted"> {t('ready.ticked')}</small>}</td>
                          <td>{languageName(row.language)}</td>
                          <td>{row.samples}</td>
                          <td>{pct(row.agreement)}</td>
                          <td>{pct(row.editedRate)} {row.reviewed > 0 && <small className="muted">{t('agent.ofN', { n: row.reviewed })}</small>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="muted small">{t('ready.note', { n: r.minSamples, pct: Math.round(r.minAgreement * 100) })}</p>
            </>
          )}
        </>
      )}
    </div>
  );
}
