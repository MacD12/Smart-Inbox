import { useCallback, useEffect, useMemo, useState } from 'react';
import { I18nContext, useI18n } from './context.js';
import { LOCALES, en } from './locales.js';

// The language list lives in locales.js (add new languages there).

const RTL = ['ar', 'he', 'fa', 'ur'];
const STORAGE_KEY = 'smartInboxLang';

function initialLocale() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (LOCALES.some((l) => l.code === saved)) return saved;
  const browser = (navigator.language || 'en').slice(0, 2).toLowerCase();
  return LOCALES.some((l) => l.code === browser) ? browser : 'en';
}

export function I18nProvider({ children }) {
  const [locale, setLocaleState] = useState(initialLocale);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = RTL.includes(locale) ? 'rtl' : 'ltr';
  }, [locale]);

  const setLocale = useCallback((code) => {
    localStorage.setItem(STORAGE_KEY, code);
    setLocaleState(code);
  }, []);

  const value = useMemo(() => {
    const dict = LOCALES.find((l) => l.code === locale)?.dict ?? en;

    /** t('inbox.why', { reason }) -> translated text with {placeholders} filled in. */
    const t = (key, vars) => {
      let s = dict[key] ?? en[key] ?? key;
      if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v ?? ''));
      return s;
    };

    const rtf = safeIntl(() => new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }));
    const names = safeIntl(() => new Intl.DisplayNames([locale], { type: 'language' }));

    /** "5 minutes ago" in the dashboard language; older than a day shows the date. */
    const timeAgo = (date) => {
      const s = Math.round((Date.now() - new Date(date)) / 1000);
      if (rtf) {
        if (s < 60) return rtf.format(0, 'second');
        if (s < 3600) return rtf.format(-Math.floor(s / 60), 'minute');
        if (s < 86400) return rtf.format(-Math.floor(s / 3600), 'hour');
      }
      return new Date(date).toLocaleDateString(locale);
    };

    /** Name of a language code in the dashboard language: "si" -> "Sinhala" / "සිංහල" / "சிங்களம்". */
    const languageName = (code) => {
      if (!code || code === 'other') return t('lang.unknown');
      if (code === 'singlish') return t('lang.singlish');
      try { return names?.of(code) || code; } catch { return code; }
    };

    /** Short weekday name, 0 = Sunday. */
    const weekday = (i) => new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(new Date(Date.UTC(2023, 0, 1 + i, 12)));

    return { locale, setLocale, t, timeAgo, languageName, weekday };
  }, [locale, setLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

function safeIntl(make) {
  try { return make(); } catch { return null; }
}

/** Dropdown to switch the dashboard language. */
export function LanguageSwitcher({ className = '' }) {
  const { locale, setLocale, t } = useI18n();
  return (
    <select className={`lang-select ${className}`} value={locale} onChange={(e) => setLocale(e.target.value)} aria-label={t('app.language')} title={t('app.language')}>
      {LOCALES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
    </select>
  );
}
