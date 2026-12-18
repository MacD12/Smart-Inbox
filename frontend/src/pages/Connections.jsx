import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';

/** Live status of the AI, Gmail and WhatsApp, with connect / test actions and setup hints. */
export default function Connections({ tick }) {
  const { t } = useI18n();
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = () => {
    setLoading(true);
    return api('/channels').then((x) => { setD(x); setError(''); }).catch((e) => setError(e.message)).finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!d) return <p className={error ? 'error' : 'muted'}>{error || t('common.loading')}</p>;

  return (
    <div className="settings connections">
      <div className="row">
        <h2>{t('conn.title')}</h2>
        <button onClick={load} disabled={loading}>{t('conn.refresh')}</button>
      </div>
      <p className="muted">{t('conn.intro')}</p>
      {error && <p className="error">{error}</p>}

      <AiCard ai={d.ai} />

      {d.email?.provider === 'imap' ? <ImapCard m={d.imap} reload={load} /> : <GmailCard g={d.gmail} reload={load} />}
      <WhatsAppCard w={d.whatsapp} />

      <p className="muted small">{t('conn.restart')}<br />{t('conn.guide')}</p>
    </div>
  );
}

/** Claude: connected only when the key is accepted. While it fails, a simple backup brain writes the drafts. */
function AiCard({ ai }) {
  const { t } = useI18n();
  const claude = ai.mode === 'claude';
  const error = claude ? (ai.check?.error || ai.lastError) : null;
  const label = !claude ? t('conn.state.notSetUp') : error ? t('conn.state.error') : t('conn.state.connected');
  return (
    <div className="card">
      <div className="row"><h3>{t('conn.ai.title')}</h3><State ok={claude && !error} bad={!!error} label={label} /></div>
      <p className="muted">{!claude ? t('conn.ai.offline') : error ? t('conn.ai.backup') : t('conn.ai.claude', { model: ai.model })}</p>
      {error && <p className="error">{t('conn.lastError', { error })}</p>}
    </div>
  );
}

function State({ ok, bad, label }) {
  return <span className={`state ${ok ? 'good' : bad ? 'bad' : 'idle'}`}>{label}</span>;
}

function Copy({ text }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <div className="copy">
      <code>{text}</code>
      <button type="button" onClick={() => navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}>
        {done ? t('conn.copied') : t('conn.copy')}
      </button>
    </div>
  );
}

function useAction() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null); // { ok, text }
  async function run(fn) {
    setBusy(true); setMsg(null);
    try { const text = await fn(); if (text) setMsg({ ok: true, text }); } catch (e) { setMsg({ ok: false, text: e.message }); } finally { setBusy(false); }
  }
  return { busy, msg, run };
}

function GmailCard({ g, reload }) {
  const { t, timeAgo } = useI18n();
  const { busy, msg, run } = useAction();
  const problem = g.connected && g.check && !g.check.ok;
  let state;
  if (!g.enabled) state = <State label={t('conn.state.off')} />;
  else if (!g.configured) state = <State label={t('conn.state.notSetUp')} />;
  else if (!g.connected) state = <State label={t('conn.state.ready')} />;
  else if (problem) state = <State bad label={t('conn.state.error')} />;
  else state = <State ok label={t('conn.state.connected')} />;

  // Open the tab first (synchronously, so popup blockers allow it), then send it to Google.
  const connect = () => run(async () => {
    const tab = window.open('', '_blank');
    try {
      const { url } = await api('/channels/gmail/connect', { method: 'POST' });
      if (tab) tab.location.href = url; else window.location.href = url;
    } catch (e) { tab?.close(); throw e; }
  });

  return (
    <div className="card">
      <div className="row"><h3>{t('conn.gmail.title')}</h3>{state}</div>
      {g.enabled && !g.configured && <p>{t('conn.gmail.steps')}</p>}
      {!g.connected && <p className="muted small">{t('conn.gmail.otherProvider')}</p>}
      {g.enabled && !g.connected && (
        <>
          <p className="muted small">{t('conn.gmail.redirect')}</p>
          <Copy text={g.redirectUri} />
        </>
      )}
      {g.connected && (
        <>
          {g.account && <p><b>{t('conn.gmail.account', { account: g.account })}</b></p>}
          {problem && <p className="error">{g.check.error}</p>}
          <p className="muted small">{t('conn.gmail.howItWorks', { seconds: g.pollSeconds })}</p>
          <p className="muted small">
            {t('conn.gmail.lastPoll', { time: g.lastPollAt ? timeAgo(g.lastPollAt) : t('conn.never') })}
            {' · '}{t('conn.gmail.totals', { processed: g.processedTotal, skipped: g.skippedTotal })}
          </p>
          {g.lastError && !problem && <p className="error small">{t('conn.lastError', { error: g.lastError })}</p>}
        </>
      )}
      <div className="actions">
        {g.configured && g.enabled && (!g.connected || problem) && (
          <button className="primary" disabled={busy} onClick={connect}>{g.connected ? t('conn.gmail.reconnect') : t('conn.gmail.connect')}</button>
        )}
        {g.connected && !problem && (
          <button disabled={busy} onClick={() => run(async () => {
            const r = await api('/channels/gmail/poll', { method: 'POST' });
            await reload();
            if (r.error) throw new Error(r.error);
            return t('conn.gmail.pollResult', { processed: r.processed, skipped: r.skipped });
          })}>{t('conn.gmail.pollNow')}</button>
        )}
        {g.hasToken && (
          <button className="link danger" disabled={busy} onClick={() => window.confirm(t('conn.gmail.confirmDisconnect')) && run(async () => {
            const r = await api('/channels/gmail/disconnect', { method: 'POST' });
            await reload();
            return r.note;
          })}>{t('conn.gmail.disconnect')}</button>
        )}
      </div>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
    </div>
  );
}

function ImapCard({ m, reload }) {
  const { t, timeAgo } = useI18n();
  const { busy, msg, run } = useAction();
  const [to, setTo] = useState('');
  const problem = m.connected && m.check && !m.check.ok;
  let state;
  if (!m.configured) state = <State label={t('conn.state.notSetUp')} />;
  else if (!m.enabled) state = <State label={t('conn.state.off')} />;
  else if (problem) state = <State bad label={t('conn.state.error')} />;
  else state = <State ok label={t('conn.state.connected')} />;

  return (
    <div className="card">
      <div className="row"><h3>{t('conn.imap.title')}</h3>{state}</div>
      {!m.configured && <p>{t('conn.imap.steps')}</p>}
      {m.connected && !problem && m.account && <p><b>{t('conn.gmail.account', { account: m.account })}</b></p>}
      {problem && <p className="error">{m.check.error}</p>}
      {(m.imap || m.smtp) && <p className="muted small">{t('conn.imap.servers', { imap: m.imap || '—', smtp: m.smtp || '—' })}</p>}
      {m.connected && (
        <>
          <p className="muted small">
            {t('conn.imap.howItWorks', { mailbox: m.mailbox, seconds: m.pollSeconds })}
            {m.saveSent && ` ${t('conn.imap.sentCopy')}`}
          </p>
          <p className="muted small">
            {t('conn.gmail.lastPoll', { time: m.lastPollAt ? timeAgo(m.lastPollAt) : t('conn.never') })}
            {' · '}{t('conn.gmail.totals', { processed: m.processedTotal, skipped: m.skippedTotal })}
          </p>
          {m.lastError && !problem && <p className="error small">{t('conn.lastError', { error: m.lastError })}</p>}
          <div className="actions">
            <button disabled={busy} onClick={() => run(async () => {
              const r = await api('/channels/imap/poll', { method: 'POST' });
              await reload();
              if (r.error) throw new Error(r.error);
              return t('conn.gmail.pollResult', { processed: r.processed, skipped: r.skipped });
            })}>{t('conn.gmail.pollNow')}</button>
          </div>
          <h4>{t('conn.imap.test')}</h4>
          <p className="muted small">{t('conn.imap.testHelp')}</p>
          <form className="actions" onSubmit={(e) => {
            e.preventDefault();
            run(async () => { await api('/channels/imap/test', { method: 'POST', body: { to } }); return t('conn.imap.testOk', { to }); });
          }}>
            <input type="email" placeholder={t('conn.imap.testTo')} value={to} onChange={(e) => setTo(e.target.value)} />
            <button className="primary" disabled={busy || !to.trim()}>{t('conn.imap.testSend')}</button>
          </form>
        </>
      )}
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
    </div>
  );
}

function WhatsAppCard({ w }) {
  const { t, timeAgo } = useI18n();
  const { busy, msg, run } = useAction();
  const [phone, setPhone] = useState('');
  const problem = w.connected && w.check && !w.check.ok;
  let state;
  if (!w.enabled) state = <State label={t('conn.state.off')} />;
  else if (!w.configured) state = <State label={t('conn.state.notSetUp')} />;
  else if (problem) state = <State bad label={t('conn.state.error')} />;
  else state = <State ok label={t('conn.state.connected')} />;

  return (
    <div className="card">
      <div className="row"><h3>{t('conn.wa.title')}</h3>{state}</div>
      {w.enabled && !w.configured && <p>{t('conn.wa.steps')}</p>}
      {w.check?.ok && (
        <p>
          <b>{t('conn.wa.number', { phone: w.check.phone, name: w.check.name })}</b>
          {w.check.quality && <span className="muted"> · {t('conn.wa.quality', { quality: w.check.quality })}</span>}
        </p>
      )}
      {problem && <p className="error">{w.check.error}</p>}

      <h4>{t('conn.wa.webhook')}</h4>
      <p className="muted small">{t('conn.wa.callbackUrl')}</p>
      {w.webhookUrl ? <Copy text={w.webhookUrl} /> : <p className="warn small">{t('conn.wa.noPublicUrl')}</p>}
      <p className="muted small">{t('conn.wa.verifyToken')}</p>
      {w.verifyToken ? <Copy text={w.verifyToken} /> : <p className="warn small">{t('conn.wa.noVerifyToken')}</p>}
      {!w.appSecretSet && <p className="warn small">{t('conn.wa.appSecretMissing')}</p>}
      <p className="muted small">
        {w.lastWebhookAt ? t('conn.wa.lastWebhook', { time: timeAgo(w.lastWebhookAt), count: w.received }) : t('conn.wa.neverWebhook')}
      </p>
      {w.lastError && <p className="error small">{t('conn.lastError', { error: w.lastError })}</p>}
      <p className="muted small">{w.templateName ? t('conn.wa.template', { name: w.templateName, lang: w.templateLang }) : t('conn.wa.noTemplate')}</p>

      {w.connected && (
        <>
          <h4>{t('conn.wa.test')}</h4>
          <p className="muted small">{t('conn.wa.testHelp')}</p>
          <form className="actions" onSubmit={(e) => {
            e.preventDefault();
            run(async () => { await api('/channels/whatsapp/test', { method: 'POST', body: { phone } }); return t('conn.wa.testOk'); });
          }}>
            <input inputMode="tel" placeholder={t('conn.wa.testPhone')} value={phone} onChange={(e) => setPhone(e.target.value)} />
            <button className="primary" disabled={busy || !phone.trim()}>{t('conn.wa.testSend')}</button>
          </form>
          {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
        </>
      )}
    </div>
  );
}
