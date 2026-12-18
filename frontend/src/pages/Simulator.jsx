import { useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';
import DecisionPanel from '../components/DecisionPanel.jsx';

const SAMPLES = [
  { labelKey: 'sample.faq', channel: 'whatsapp', name: 'Nimal', phone: '94771234567', text: 'Hi, what are your opening hours?' },
  { labelKey: 'sample.singlish', channel: 'whatsapp', name: 'Kasun', phone: '94719876543', text: 'machan mata website ekak ona, kiyada price eka?' },
  { labelKey: 'sample.quote', channel: 'email', name: 'Amaya Silva', email: 'amaya@example.com', subject: 'Quotation', text: 'Hello, I am interested in a new website for my bakery. What is the price?' },
  { labelKey: 'sample.urgent', channel: 'email', name: 'Ruwan', email: 'ruwan@example.com', subject: 'Site down', text: 'Our website is not working since this morning. Please help urgently!' },
  { labelKey: 'sample.complaint', channel: 'email', name: 'Dilani', email: 'dilani@example.com', subject: 'Unhappy', text: 'I am very disappointed with the delays. I want a refund.' },
  { labelKey: 'sample.sinhala', channel: 'whatsapp', name: 'Sunil', phone: '94775556677', text: 'ආයුබෝවන්, ඔබගේ කාර්යාලය විවෘත වේලාවන් මොනවාද?' },
  { labelKey: 'sample.tamil', channel: 'whatsapp', name: 'Priya', phone: '94763334455', text: 'வணக்கம், உங்கள் அலுவலகம் திறந்திருக்கும் நேரம் என்ன?' },
  { labelKey: 'sample.german', channel: 'email', name: 'Jonas Weber', email: 'jonas@example.de', subject: 'Anfrage Website', text: 'Guten Tag, ich hätte gerne ein Angebot für eine neue Website. Was kostet das bitte?' },
];

export default function Simulator({ tick, onOpen, onNavigate }) {
  const { t, languageName } = useI18n();
  const [form, setForm] = useState(SAMPLES[0]);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [how, setHow] = useState(false);

  async function send(e) {
    e.preventDefault(); setBusy(true); setError(''); setResult(null);
    try {
      const { labelKey, ...body } = form; // eslint-disable-line no-unused-vars
      if (body.channel === 'email') delete body.phone; else { delete body.email; delete body.subject; }
      setResult(await api('/simulate', { method: 'POST', body }));
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  const a = result?.analysis;
  return (
    <div>
      <h2>{t('sim.title')}</h2>
      <p className="muted">{t('sim.intro')}</p>
      <div className="samples">{SAMPLES.map((s) => <button key={s.labelKey} onClick={() => setForm(s)}>{t(s.labelKey)}</button>)}</div>
      <div className="grid2">
        <form className="card" onSubmit={send}>
          <label>{t('sim.channel')}
            <select value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}>
              <option value="whatsapp">{t('channel.whatsapp')}</option><option value="email">{t('channel.email')}</option>
            </select>
          </label>
          <label>{t('sim.name')}<input value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          {form.channel === 'email' ? (
            <>
              <label>{t('sim.email')}<input value={form.email || ''} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
              <label>{t('sim.subject')}<input dir="auto" value={form.subject || ''} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></label>
            </>
          ) : (
            <label>{t('sim.phone')}<input value={form.phone || ''} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
          )}
          <label>{t('sim.message')}<textarea dir="auto" rows={4} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} /></label>
          {error && <p className="error">{error}</p>}
          <button className="primary" disabled={busy}>{busy ? t('sim.processing') : t('sim.send')}</button>
        </form>
        {result && (
          <div className="card result">
            <h3>{t('sim.result')}</h3>
            <table>
              <tbody>
                <tr><td>{t('sim.type')}</td><td><b>{t(`category.${a.category}`)}</b></td></tr>
                <tr><td>{t('sim.language')}</td><td>{languageName(a.language)}</td></tr>
                <tr><td>{t('sim.urgencyMood')}</td><td>{t(`urgency.${a.urgency}`)} / {t(`sentiment.${a.sentiment}`)}</td></tr>
                <tr><td>{t('sim.confidence')}</td><td>{Math.round(a.confidence * 100)}%</td></tr>
                <tr><td>{t('sim.decision')}</td><td><b className={`decision dec-${result.decision.action}`}>{t(`decision.${result.decision.action}`)}</b></td></tr>
                <tr><td>{t('sim.why')}</td><td>{result.decision.reason}</td></tr>
                {a.task_title && <tr><td>{t('sim.task')}</td><td>{a.task_title}</td></tr>}
              </tbody>
            </table>
            {a.reply && <><h4>{t('sim.reply')}</h4><pre dir="auto">{a.reply}</pre></>}
            <div className="actions">
              <button onClick={() => setHow(true)}>{t('how.open')}</button>
              <button onClick={() => onOpen(result.conversationId)}>{t('sim.open')}</button>
            </div>
            {how && <DecisionPanel messageId={result.messageId} tick={tick} onClose={() => setHow(false)} onNavigate={onNavigate} />}
          </div>
        )}
      </div>
    </div>
  );
}
