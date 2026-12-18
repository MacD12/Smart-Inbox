import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';

const MODES = ['off', 'shadow', 'on'];

/** Settings: may the system's own brain answer without Claude, and which message types? value: the settings being edited. */
export default function LocalBrain({ value, onChange }) {
  const { t, languageName } = useI18n();
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => { api('/agent/readiness').then((r) => setRows(r.rows)).catch((e) => setError(e.message)); }, []);
  const mode = value.localAnswering;
  const ticked = value.localRows;
  // Ready rows can be ticked. A ticked row that is no longer ready stays visible, so it can be switched off.
  const ready = rows.filter((r) => r.ready).map((r) => r.key);
  const shown = [...new Set([...ready, ...ticked])];
  const name = (key) => { const [category, language] = key.split(':'); return `${t(`category.${category}`)} · ${languageName(language)}`; };

  return (
    <div className="card" id="own-brain">
      <h3>{t('local.title')}</h3>
      <div className="segmented">
        {MODES.map((m) => <button key={m} className={mode === m ? 'active' : ''} onClick={() => onChange({ localAnswering: m })}>{t(`local.mode.${m}`)}</button>)}
      </div>
      <p className="muted small">{t(`local.mode.${mode}.help`)}</p>
      {mode === 'on' && (
        <>
          <h4>{t('local.rows')}</h4>
          {error ? <p className="error">{error}</p> : shown.length === 0 ? <p className="muted">{t('local.rows.none')}</p> : (
            <div className="checks">
              {shown.map((key) => (
                <label key={key} className="check">
                  <input type="checkbox" checked={ticked.includes(key)}
                    onChange={(e) => onChange({ localRows: e.target.checked ? [...ticked, key] : ticked.filter((x) => x !== key) })} />
                  {name(key)}{!ready.includes(key) && <small className="muted"> ({t('local.rows.paused')})</small>}
                </label>
              ))}
            </div>
          )}
          <label>{t('local.threshold')} <b>{Math.round(value.localExampleThreshold * 100)}%</b>
            <input type="range" min="0.6" max="1" step="0.05" value={value.localExampleThreshold} onChange={(e) => onChange({ localExampleThreshold: Number(e.target.value) })} />
          </label>
          <p className="muted small">{t('local.never')}</p>
        </>
      )}
    </div>
  );
}
