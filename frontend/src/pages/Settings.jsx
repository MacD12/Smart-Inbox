import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';
import EmailBranding from '../components/EmailBranding.jsx';
import LocalBrain from '../components/LocalBrain.jsx';
import { usd } from '../format.js';

const MODES = ['off', 'draft', 'auto'];
const AUTO_OK = ['faq', 'lead', 'support', 'project_update', 'other']; // complaint/payment/personal are blocked server-side

// Languages offered for the default reply language and away-message translations.
// Claude replies in any language; this list only drives these two settings.
const REPLY_LANGUAGES = ['en', 'de', 'si', 'ta', 'hi', 'fr', 'es', 'it', 'nl', 'ru', 'zh', 'ja', 'ko', 'ar'];
const AWAY_DEFAULTS = ['de', 'si', 'ta']; // always shown as translation rows

export default function Settings() {
  const { t, locale, weekday, languageName } = useI18n();
  const [s, setS] = useState(null);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { api('/settings').then(setS).catch((e) => setError(e.message)); }, []);
  if (!s) return <p className="muted">{error || t('common.loading')}</p>;

  const set = (patch) => { setS({ ...s, ...patch }); setSaved(''); };
  const awayMessages = s.awayMessages || {};
  const defaultLanguage = s.defaultLanguage || 'en';
  const awayRows = [...new Set([...AWAY_DEFAULTS, ...Object.keys(awayMessages)])].filter((c) => c !== defaultLanguage);
  const addable = [...REPLY_LANGUAGES, 'singlish'].filter((c) => c !== defaultLanguage && !awayRows.includes(c));
  const setAway = (code, text) => set({ awayMessages: { ...awayMessages, [code]: text } });
  const removeAway = (code) => { const next = { ...awayMessages }; delete next[code]; set({ awayMessages: next }); };

  async function save() {
    setError('');
    try {
      const { killSwitch, channelModes, autoSendCategories, confidenceThreshold, escalateBelowConfidence, cacheTtl, cacheEscalateModel, dailyAiBudgetUsd, monthlyAiBudgetUsd, localAnswering, localRows, localExampleThreshold, businessHours, awayEnabled, awayMessage, maxAutoRepliesPerContactPerHour, whatsappDebounceSeconds, tone, emailBranding } = s;
      const updated = await api('/settings', {
        method: 'PUT',
        body: { killSwitch, channelModes, autoSendCategories, confidenceThreshold, escalateBelowConfidence, cacheTtl, cacheEscalateModel, dailyAiBudgetUsd, monthlyAiBudgetUsd, localAnswering, localRows, localExampleThreshold, businessHours, awayEnabled: awayEnabled !== false, awayMessage, awayMessages, defaultLanguage, maxAutoRepliesPerContactPerHour, whatsappDebounceSeconds, tone, emailBranding },
      });
      setS({ ...s, awayMessages: updated.awayMessages || {} }); // server drops empty translations
      setSaved(t('settings.saved'));
    } catch (e) { setError(e.message); }
  }

  return (
    <div className="settings">
      <h2>{t('settings.title')}</h2>
      <div className="card status-row">
        <span>{t('settings.ai')}: <b>{s.system.aiMode === 'claude' ? t('settings.claude', { model: s.system.model }) : t('settings.offline')}</b></span>
        <span>{t('channel.email')} ({s.system.emailProvider === 'imap' ? 'IMAP/SMTP' : 'Gmail'}): <b className={s.system.emailConnected ? 'ok' : 'warn'}>{s.system.emailConnected ? t('settings.connected') : t('settings.simulated')}</b></span>
        <span>{t('channel.whatsapp')}: <b className={s.system.whatsappConnected ? 'ok' : 'warn'}>{s.system.whatsappConnected ? t('settings.connected') : t('settings.simulated')}</b></span>
      </div>

      <div className={`card kill ${s.killSwitch ? 'on' : ''}`}>
        <div>
          <h3>{t('settings.kill.title')}</h3>
          <p className="muted">{t('settings.kill.help')}</p>
        </div>
        <button className={s.killSwitch ? 'danger-btn' : ''} onClick={() => set({ killSwitch: !s.killSwitch })}>{s.killSwitch ? t('settings.kill.paused') : t('settings.kill.pause')}</button>
      </div>

      <div className="card">
        <h3>{t('settings.modes.title')}</h3>
        {['email', 'whatsapp'].map((ch) => (
          <div className="mode-row" key={ch}>
            <b>{t(`channel.${ch}`)}</b>
            <div className="segmented">
              {MODES.map((m) => (
                <button key={m} className={s.channelModes[ch] === m ? 'active' : ''} title={t(`mode.${m}.help`)}
                  onClick={() => set({ channelModes: { ...s.channelModes, [ch]: m } })}>{t(`mode.${m}`)}</button>
              ))}
            </div>
          </div>
        ))}
        <h4>{t('settings.autoTypes')}</h4>
        <div className="checks">
          {AUTO_OK.map((c) => (
            <label key={c} className="check">
              <input type="checkbox" checked={s.autoSendCategories.includes(c)}
                onChange={(e) => set({ autoSendCategories: e.target.checked ? [...s.autoSendCategories, c] : s.autoSendCategories.filter((x) => x !== c) })} />
              {t(`category.${c}`)}
            </label>
          ))}
        </div>
        <p className="muted small">{t('settings.neverAuto')}</p>
        <label>{t('settings.minConfidence')} <b>{Math.round(s.confidenceThreshold * 100)}%</b>
          <input type="range" min="0.5" max="1" step="0.01" value={s.confidenceThreshold} onChange={(e) => set({ confidenceThreshold: Number(e.target.value) })} />
        </label>
        {s.system.escalateModel && (
          <>
            <label>{t('settings.escalate')} <b>{Math.round(s.escalateBelowConfidence * 100)}%</b>
              <input type="range" min="0" max="1" step="0.05" value={s.escalateBelowConfidence} onChange={(e) => set({ escalateBelowConfidence: Number(e.target.value) })} />
            </label>
            <p className="muted small">{t('settings.escalate.help', { model: s.system.escalateModel })}</p>
          </>
        )}
        <label>{t('settings.maxPerHour')}
          <input type="number" min="1" max="50" value={s.maxAutoRepliesPerContactPerHour} onChange={(e) => set({ maxAutoRepliesPerContactPerHour: Number(e.target.value) })} />
        </label>
        <label>{t('settings.debounce')}
          <input type="number" min="0" max="120" value={s.whatsappDebounceSeconds} onChange={(e) => set({ whatsappDebounceSeconds: Number(e.target.value) })} />
        </label>
        <p className="muted small">{t('settings.debounce.help')}</p>
      </div>

      <div className="card">
        <h3>{t('settings.cost.title')}</h3>
        <div className="inline">
          {[['day', 'dailyAiBudgetUsd'], ['month', 'monthlyAiBudgetUsd']].map(([period, field]) => (
            <label key={field}>{t(`settings.budget.${period}`)}
              <input type="number" min="0" step="0.5" value={s[field]} onChange={(e) => set({ [field]: Math.max(0, Number(e.target.value)) })} />
              <span className="muted small">{t('settings.budget.spent', { usd: usd(s.system.budget.periods.find((p) => p.period === period).usd, locale) })}</span>
            </label>
          ))}
        </div>
        <p className="muted small">{t('settings.budget.help')}</p>
        {s.system.budget.unknown > 0 && <p className="error small">{t('settings.budget.unknown', { n: s.system.budget.unknown })}</p>}
        <label>{t('settings.cacheTtl')}
          <select value={s.cacheTtl} onChange={(e) => set({ cacheTtl: e.target.value })}>
            {['1h', '5m'].map((x) => <option key={x} value={x}>{t(`cache.ttl.${x}`)}</option>)}
          </select>
        </label>
        <p className="muted small">{t('settings.cacheTtl.help')}</p>
        {s.system.escalateModel && (
          <>
            <label className="check">
              <input type="checkbox" checked={s.cacheEscalateModel} onChange={(e) => set({ cacheEscalateModel: e.target.checked })} />
              {t('settings.cacheSecond', { model: s.system.escalateModel })}
            </label>
            <p className="muted small">{t('settings.cacheSecond.help')}</p>
          </>
        )}
      </div>

      <LocalBrain value={s} onChange={set} />

      <div className="card">
        <h3>{t('settings.hours.title')}</h3>
        <div className="inline">
          <label>{t('settings.timezone')}<input value={s.businessHours.timezone} onChange={(e) => set({ businessHours: { ...s.businessHours, timezone: e.target.value } })} /></label>
          <label>{t('settings.opens')}<input type="time" value={s.businessHours.start} onChange={(e) => set({ businessHours: { ...s.businessHours, start: e.target.value } })} /></label>
          <label>{t('settings.closes')}<input type="time" value={s.businessHours.end} onChange={(e) => set({ businessHours: { ...s.businessHours, end: e.target.value } })} /></label>
        </div>
        <div className="checks">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <label key={i} className="check">
              <input type="checkbox" checked={s.businessHours.days.includes(i)}
                onChange={(e) => set({ businessHours: { ...s.businessHours, days: e.target.checked ? [...s.businessHours.days, i].sort() : s.businessHours.days.filter((x) => x !== i) } })} />
              {weekday(i)}
            </label>
          ))}
        </div>
        <label className="check">
          <input type="checkbox" checked={s.awayEnabled !== false} onChange={(e) => set({ awayEnabled: e.target.checked })} />
          {t('settings.awayEnabled')}
        </label>
        {s.awayEnabled === false && <p className="muted small">{t('settings.awayOff')}</p>}
        <label>{t('settings.away')}
          <textarea dir="auto" rows={3} value={s.awayMessage} disabled={s.awayEnabled === false} onChange={(e) => set({ awayMessage: e.target.value })} />
        </label>
      </div>

      <div className="card">
        <h3>{t('settings.languages.title')}</h3>
        <p className="muted">{t('settings.languages.help')}</p>
        <label>{t('settings.defaultLanguage')}
          <select value={defaultLanguage} onChange={(e) => set({ defaultLanguage: e.target.value })}>
            {REPLY_LANGUAGES.map((c) => <option key={c} value={c}>{languageName(c)}</option>)}
          </select>
        </label>
        <h4>{t('settings.awayTranslations')}</h4>
        <p className="muted small">{t('settings.awayTranslations.help')}</p>
        {awayRows.map((code) => (
          <label key={code}>
            <span className="row">
              <span>{languageName(code)}</span>
              {!AWAY_DEFAULTS.includes(code) && <button type="button" className="link danger" onClick={() => removeAway(code)}>{t('settings.remove')}</button>}
            </span>
            <textarea dir="auto" rows={2} value={awayMessages[code] || ''} placeholder={s.awayMessage} onChange={(e) => setAway(code, e.target.value)} />
          </label>
        ))}
        {addable.length > 0 && (
          <select value="" onChange={(e) => e.target.value && setAway(e.target.value, '')} className="add-lang">
            <option value="">{t('settings.addLanguage')}</option>
            {addable.map((c) => <option key={c} value={c}>{languageName(c)}</option>)}
          </select>
        )}
      </div>

      <EmailBranding value={s.emailBranding} onChange={(emailBranding) => set({ emailBranding })} />

      <div className="card">
        <h3>{t('settings.tone')}</h3>
        <textarea dir="auto" rows={3} value={s.tone} onChange={(e) => set({ tone: e.target.value })} />
      </div>

      {error && <p className="error">{error}</p>}
      <div className="actions sticky"><button className="primary" onClick={save}>{t('settings.save')}</button> <span className="ok">{saved}</span></div>
    </div>
  );
}
