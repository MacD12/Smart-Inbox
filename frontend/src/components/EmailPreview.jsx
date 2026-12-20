import { useEffect, useRef, useState } from 'react';
import { Monitor, Smartphone, X } from 'lucide-react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';

const SIZES = [['computer', Monitor], ['phone', Smartphone]];
// Links open in a new tab, so they can be tested without leaving the preview.
const withLinks = (html) => html.replace('<head>', '<head><base target="_blank">');

/** "View as email": a reply exactly as the server sends it, with logo, colours, price cards and signature. Looking only: nothing can be sent from here. */
export default function EmailPreview({ conversationId, body, sent, onClose }) {
  const { t } = useI18n();
  const dialog = useRef(null);
  const [mail, setMail] = useState(null);
  const [error, setError] = useState('');
  const [size, setSize] = useState('computer');

  useEffect(() => {
    let open = true;
    api(`/conversations/${conversationId}/email-preview`, { method: 'POST', body: { body } }).then((x) => open && setMail(x)).catch((e) => open && setError(e.message));
    return () => { open = false; };
  }, [conversationId, body]);
  useEffect(() => {
    const el = dialog.current;
    el.showModal(); // the browser keeps the keyboard inside and closes it with Esc
    return () => el.close();
  }, []);

  return (
    <dialog ref={dialog} className="how mail-view" aria-labelledby="mail-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="how-top">
        <h3 id="mail-title">{t('mail.title')}</h3>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t('mail.close')} title={t('mail.close')}><X size={18} /></button>
      </div>
      {error && <p className="error">{error}</p>}
      {!mail && !error && <p className="muted">{t('common.loading')}</p>}
      {mail && (
        <>
          <div className="mail-head">
            <dl>
              {mail.from && <><dt>{t('mail.from')}</dt><dd>{mail.from}</dd></>}
              <dt>{t('mail.to')}</dt><dd>{mail.to}</dd>
              <dt>{t('mail.subject')}</dt><dd dir="auto"><b>{mail.subject}</b></dd>
            </dl>
            {mail.html && (
              <div className="segmented small" role="group" aria-label={t('mail.size')}>
                {SIZES.map(([key, Icon]) => (
                  <button key={key} type="button" className={size === key ? 'active' : ''} aria-pressed={size === key} onClick={() => setSize(key)}><Icon size={14} aria-hidden="true" /> {t(`mail.${key}`)}</button>
                ))}
              </div>
            )}
          </div>
          {mail.html
            ? <div className={`mail-stage ${size}`}><iframe title={t('mail.title')} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={withLinks(mail.html)} /></div>
            : <><p className="how-note">{t('mail.off')}</p><div className="how-reply how-text" dir="auto">{mail.text}</div></>}
          <p className="muted small">{t(sent ? 'mail.sentNote' : 'mail.draftNote')}</p>
        </>
      )}
    </dialog>
  );
}
