import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';

const TEXT_FIELDS = [
  ['brandName', 80], ['tagline', 120], ['signOff', 60], ['signatureName', 80],
  ['phone', 40], ['email', 120], ['website', 200], ['bookingUrl', 300], ['instagram', 120], ['address', 200], ['footerNote', 200],
];

/** Settings card: the branded layout and signature added to every email reply, with a live preview. */
export default function EmailBranding({ value = {}, onChange }) {
  const { t } = useI18n();
  const [lang, setLang] = useState('en');
  const [preview, setPreview] = useState({ html: '', error: '' });
  const b = value;
  const set = (patch) => onChange({ ...b, ...patch });

  // Re-render the preview shortly after typing stops.
  useEffect(() => {
    const id = setTimeout(() => {
      const { enabled, ...fields } = b; // eslint-disable-line no-unused-vars
      api('/settings/email-preview', { method: 'POST', body: { emailBranding: fields, language: lang } })
        .then((r) => setPreview({ html: r.html, error: '' }))
        .catch((e) => setPreview((p) => ({ ...p, error: e.message })));
    }, 400);
    return () => clearTimeout(id);
  }, [JSON.stringify(b), lang]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="card">
      <h3>{t('brand.title')}</h3>
      <p className="muted">{t('brand.help')}</p>
      <label className="check">
        <input type="checkbox" checked={b.enabled !== false} onChange={(e) => set({ enabled: e.target.checked })} />
        {t('brand.enabled')}
      </label>
      {b.enabled === false && <p className="muted small">{t('brand.off')}</p>}

      <div className="brand-layout">
        <div className="brand-grid">
          {TEXT_FIELDS.map(([key, max]) => (
            <label key={key}>{t(`brand.${key}`)}
              <input dir="auto" value={b[key] || ''} maxLength={max} placeholder={t(`brand.${key}.ph`)} onChange={(e) => set({ [key]: e.target.value })} />
            </label>
          ))}
          <label className="wide">{t('brand.logoUrl')}
            <input value={b.logoUrl || ''} maxLength={500} placeholder="https://…/logo.png" onChange={(e) => set({ logoUrl: e.target.value.trim() })} />
          </label>
          <label>{t('brand.brandColor')}
            <span className="color-pick"><input type="color" value={b.brandColor || '#0f766e'} onChange={(e) => set({ brandColor: e.target.value })} /><code>{b.brandColor}</code></span>
          </label>
          <label>{t('brand.accentColor')}
            <span className="color-pick"><input type="color" value={b.accentColor || '#0f766e'} onChange={(e) => set({ accentColor: e.target.value })} /><code>{b.accentColor}</code></span>
          </label>
        </div>

        <div className="email-preview">
          <div className="row">
            <b>{t('brand.preview')}</b>
            <div className="segmented small">
              {['en', 'de', 'si', 'ta'].map((l) => (
                <button key={l} type="button" className={lang === l ? 'active' : ''} onClick={() => setLang(l)}>{l.toUpperCase()}</button>
              ))}
            </div>
          </div>
          {preview.error && <p className="error small">{preview.error}</p>}
          <iframe title={t('brand.preview')} sandbox="" srcDoc={preview.html} />
          <p className="muted small">{t('brand.previewHelp')}</p>
        </div>
      </div>
    </div>
  );
}
