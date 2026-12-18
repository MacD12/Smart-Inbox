import { useEffect, useRef, useState } from 'react';
import { Check, Minus, UserRound, X } from 'lucide-react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';
import { usd } from '../format.js';
import { CategoryPill } from './Pills.jsx';

/**
 * "How it decided": the steps of one message, what the own brain found, what Claude answered and what it cost.
 * messageId loads a saved decision (the customer's message or our reply to it); decision is one that was never saved (Try it).
 * onEdit is given by the Inbox only: without it nothing can be sent from here.
 */
export default function DecisionPanel({ messageId, decision, tick, onClose, onEdit, onNavigate }) {
  const { t } = useI18n();
  const dialog = useRef(null);
  const [d, setD] = useState(decision ?? null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!messageId) return undefined;
    let open = true;
    api(`/agent/decision/${messageId}`).then((x) => { if (open) { setD(x); setError(''); } }).catch((e) => open && setError(e.message));
    return () => { open = false; };
  }, [messageId, tick, reload]);
  useEffect(() => {
    const el = dialog.current;
    el.showModal(); // the browser keeps the keyboard inside and closes it with Esc
    return () => el.close();
  }, []);

  return (
    <dialog ref={dialog} className="how" aria-labelledby="how-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="how-top">
        <h3 id="how-title">{t('how.title')}</h3>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t('how.close')} title={t('how.close')}><X size={18} /></button>
      </div>
      {error && <p className="error">{error}</p>}
      {d ? <Decision d={d} onChanged={() => setReload((n) => n + 1)} onClose={onClose} onEdit={onEdit} onNavigate={onNavigate} /> : !error && <p className="muted">{t('common.loading')}</p>}
    </dialog>
  );
}

const CLAUDE = ['claude', 'claude_escalated'];
const round = (x) => `${Math.round(x * 100)}%`;
const floor = (x) => `${Math.floor(Math.min(x, 1) * 100 + 1e-9)}%`; // 79.6% is not 80%: here the limit counts

function Decision({ d, onChanged, onClose, onEdit, onNavigate }) {
  const { t, locale } = useI18n();
  const { message, reply, call, shadow } = d;
  const own = d.own?.checks ? d.own : null;
  const answered = call && call.route !== 'skipped';

  return (
    <>
      <Header message={message} reply={reply} call={call} />
      {!d.tracked && <p className="how-note">{t(message.waiting ? 'how.waiting' : 'how.untracked')}</p>}
      {call && (
        <div className="how-numbers">
          <Number label={t('how.answeredBy')} value={t(`work.route.${call.route}`)} note={CLAUDE.includes(call.route) ? call.model : null} text />
          <Number label={t('how.confidence')} value={answered && call.confidence != null ? round(call.confidence) : '—'} />
          <Number label={t('how.cost')} value={call.costUsd == null ? '—' : usd(call.costUsd, locale)} note={call.costUsd == null ? t('how.noPrice') : null} />
          <Number label={t('how.time')} value={call.latencyMs == null ? '—' : t('how.seconds', { n: `${call.latencyMs < 100 ? '< ' : ''}${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(Math.max(call.latencyMs, 100) / 1000)}` })} />
        </div>
      )}
      {d.steps.length > 0 && <Steps steps={d.steps} />}
      <div className="how-cards">
        {d.tracked && answered && <OwnBrain own={own} step={d.steps.find((s) => s.stage === 'own_brain')} />}
        {(answered || reply) && <Answer d={d} />}
      </div>
      {shadow && (
        <p className={`how-line ${shadow.agreed ? 'good' : 'bad'}`}>
          {shadow.agreed ? <Check size={16} aria-hidden="true" /> : <X size={16} aria-hidden="true" />}
          {shadow.agreed ? t('how.agreed', { category: t(`category.${shadow.category}`) })
            : shadow.sameCategory ? t('how.otherSource')
              : t('how.otherCategory', { own: t(`category.${shadow.category}`), claude: t(`category.${call.category}`) })}
        </p>
      )}
      <Actions d={d} onChanged={onChanged} onClose={onClose} onEdit={onEdit} onNavigate={onNavigate} />
    </>
  );
}

function Number({ label, value, note, text }) {
  return <div><span>{label}</span><b className={text ? 'words' : ''}>{value}</b>{note && <small className="muted">{note}</small>}</div>;
}

// ---- Header ----

function Header({ message, reply, call }) {
  const { t, locale, languageName } = useI18n();
  const about = [
    message.from, message.channel && t(`channel.${message.channel}`), call?.language && languageName(call.language),
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(message.at)),
    message.count > 1 && t('how.together', { n: message.count }),
  ].filter(Boolean);
  const [color, label] = badge(message, reply, call);
  return (
    <header className="how-head">
      <div>
        <Long className="how-question" text={`“${message.text}”`} lines={3} />
        <div className="muted small">{about.join(' · ')}</div>
      </div>
      <span className={`state ${color}`}>{t(label)}</span>
    </header>
  );
}

function badge(message, reply, call) {
  if (call?.source === 'try') return ['idle', 'how.badge.try'];
  if (reply?.status === 'draft') return ['idle', 'how.badge.draft'];
  if (reply?.status === 'failed') return ['bad', 'how.badge.failed'];
  if (reply?.status === 'rejected') return ['bad', 'how.badge.rejected'];
  if (reply) return ['good', call?.route === 'local' && reply.sentBy === 'ai_auto' ? 'how.badge.own' : 'how.badge.sent'];
  return message.waiting ? ['idle', 'how.badge.waiting'] : ['none', 'how.badge.none'];
}

/** A text that starts short; the rest opens with a click. */
function Long({ text, lines, className = '' }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const long = text.length > lines * 90 || text.split('\n').length > lines;
  return (
    <div className={className}>
      <div className={`how-text ${long && !open ? 'short' : ''}`} style={{ WebkitLineClamp: lines }} dir="auto">{text}</div>
      {long && <button type="button" className="link small" onClick={() => setOpen(!open)}>{t(open ? 'how.less' : 'how.more')}</button>}
    </div>
  );
}

// ---- Steps ----

const ICONS = { passed: Check, stopped: X, unused: Minus, person: UserRound };

function tone({ stage, result }) {
  if (stage === 'outcome') return { auto_send: 'passed', draft: 'person' }[result] ?? 'unused';
  if (result === 'skipped') return 'unused';
  return result === 'stop' || (stage === 'budget' && result === 'exit') ? 'stopped' : 'passed';
}

/** What happened in a step, in words. Empty when "passed" says it all. */
function stepText(t, { stage, result, detail = {} }) {
  const { code, why } = detail;
  if (stage === 'outcome') return t(`how.outcome.${result}`);
  if (code === 'not_reached') return t('how.step.not_reached');
  if (stage === 'combine' && result === 'pass') return t('how.together', { n: detail.messages });
  if (stage === 'own_brain' && code === 'checks') return t('how.step.own_brain.checks', { n: detail.failed.length });
  if (stage === 'claude' && result === 'pass') return detail.model;
  if (stage === 'claude' && result === 'stop') return t('how.step.claude.failed', { code });
  if (stage === 'second_model' && why) {
    const asked = t(`how.step.second_model.${why}`);
    return result === 'pass' ? asked : `${asked} ${code === 'paused' ? t('how.step.second_model.paused') : t('how.step.claude.failed', { code })}`;
  }
  if (stage === 'rules' && result === 'pass') return t('how.step.rules.pass', { pct: round(detail.confidence), needed: round(detail.needed) });
  if (stage === 'rules' && result === 'stop' && code !== 'unseen') return t(`agent.reason.${code}`, { threshold: detail.needed == null ? '' : round(detail.needed) });
  return code ? t(`how.step.${stage}.${code}`) : '';
}

function Steps({ steps }) {
  const { t } = useI18n();
  const list = steps.map((s) => ({ ...s, tone: tone(s), name: t(`how.stage.${s.stage}`), text: stepText(t, s) }));
  // A step that stopped, or that finished the message early, says why under the row.
  const told = list.filter((s) => s.text && (s.tone === 'stopped' || s.result === 'exit'));
  return (
    <section>
      <h4>{t('how.steps')}</h4>
      <ol className="how-steps">
        {list.map((s) => {
          const Icon = ICONS[s.tone];
          return (
            <li key={s.stage} className={s.tone} title={s.text || t(`how.tone.${s.tone}`)}>
              <Icon size={13} aria-hidden="true" />{s.stage === 'outcome' ? s.text : s.name}
              <span className="sr-only"> ({t(`how.tone.${s.tone}`)}{s.text && s.stage !== 'outcome' ? `: ${s.text}` : ''})</span>
            </li>
          );
        })}
      </ol>
      {told.map((s) => <p key={s.stage} className="small how-why"><b>{s.name}:</b> {s.text}</p>)}
    </section>
  );
}

// ---- Own brain ----

// These stay with Claude or a person, whatever the own brain learns.
const ALWAYS = ['seen', 'no_complaint_before', 'category', 'no_negative_words', 'example_type', 'no_quote'];
const LESSON = ['source', 'similarity', 'same_details', 'reply_language'];

function useChecks() {
  const { t, languageName } = useI18n();
  const rowName = (key) => { const [category, language] = key.split(':'); return `${t(`category.${category}`)} · ${languageName(language)}`; };
  const text = ({ check, ok, detail = {} }) => t(`how.check.${check}${check === 'row_ready' && !detail.samples ? '.none' : ok === false ? '.no' : ''}`, {
    ...(check === 'mode' && { mode: t(`local.mode.${detail.mode}`) }),
    ...(check === 'category' && { category: t(`category.${detail.category}`) }),
    ...(check === 'language' && { language: languageName(detail.language) }),
    ...(check === 'similarity' && { pct: floor(detail.score), needed: round(detail.needed) }),
    ...(check === 'no_handoff' && { title: detail.title ?? t('how.deleted') }),
    ...(check === 'reply_language' && { reply: languageName(detail.reply), needed: languageName(detail.needed) }),
    ...(check === 'row_ready' && { row: rowName(detail.row), samples: detail.samples, min: detail.minSamples, pct: floor(detail.agreement ?? 0), needed: round(detail.minAgreement) }),
    ...(check === 'row_ticked' && { row: rowName(detail.row) }),
  });

  /** The failed checks as things to do. */
  const tips = (checks) => {
    const failed = new Map(checks.filter((c) => c.ok === false).map((c) => [c.check, c.detail ?? {}]));
    if (ALWAYS.some((c) => failed.has(c))) return [t('how.tip.always')];
    if (failed.has('language')) return [t('how.tip.language')];
    const list = [];
    if (LESSON.some((c) => failed.has(c))) list.push(t('how.tip.lesson'));
    if (failed.has('no_other_person')) list.push(t('how.tip.name'));
    if (failed.has('no_handoff')) list.push(t('how.tip.handoff', { title: failed.get('no_handoff').title ?? t('how.deleted'), label: t('kb.handoff') }));
    const row = failed.get('row_ready');
    if (row) {
      list.push(row.samples < row.minSamples ? t('how.tip.samples', { n: row.minSamples - row.samples, row: rowName(row.row) })
        : t('how.tip.agreement', { row: rowName(row.row), needed: round(row.minAgreement) }));
    }
    if (failed.has('row_ticked')) list.push(t('how.tip.tick', { row: rowName(failed.get('row_ticked').row) }));
    if (failed.has('mode')) list.push(t('how.tip.mode', { mode: t('local.mode.on') }));
    return list;
  };
  return { text, tips };
}

function OwnBrain({ own, step }) {
  const { t } = useI18n();
  const { text, tips } = useChecks();
  if (!own) return <div className="how-card"><h4>{t('work.route.local')}</h4><p className="muted">{stepText(t, step)}</p></div>;

  const order = [false, true, null];
  const checks = own.checks.filter((c) => c.check !== 'spam' || c.detail.spam).sort((a, b) => order.indexOf(a.ok) - order.indexOf(b.ok));
  const todo = tips(checks);
  return (
    <div className="how-card">
      <h4>{t('work.route.local')}</h4>
      {own.example?.score >= 0.01 ? (
        <div className="how-lesson">
          <span className="muted small">{t('how.closest', { pct: floor(own.example.score) })}</span>
          {own.example.title == null ? <span className="muted">{t('how.deleted')}</span> : <Long text={own.example.title} lines={2} />}
        </div>
      ) : <p className="muted small">{t('how.noLesson')}</p>}
      <ul className="how-checks">
        {checks.map((c) => {
          const state = c.ok ? 'passed' : c.ok === false ? 'failed' : 'unused';
          const Icon = { passed: Check, failed: X, unused: Minus }[state];
          return (
            <li key={c.check} className={state}>
              <Icon size={14} aria-hidden="true" />
              <span><span className="sr-only">{t(`how.tone.${state}`)}: </span>{text(c)}</span>
            </li>
          );
        })}
      </ul>
      {todo.length > 0 && (
        <div className="how-tips">
          <b>{t('how.tips')}</b>
          <ul>{todo.map((x) => <li key={x} dir="auto">{x}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

// ---- The answer ----

function Answer({ d }) {
  const { t } = useI18n();
  const { reply, call, used, usedMissing } = d;
  const title = CLAUDE.includes(call?.route) ? 'how.answer.claude' : call?.route === 'local' ? 'how.answer.own' : call?.route === 'fallback' ? 'how.answer.backup' : 'how.answer.reply';
  return (
    <div className="how-card">
      <h4>{t(title)}</h4>
      {reply?.draft ? <Long className="how-reply" text={reply.draft} lines={7} /> : <p className="muted">{t('how.noReply')}</p>}
      {reply?.edited && <><p className="muted small">{t('how.edited')}</p><Long className="how-reply" text={reply.text} lines={7} /></>}
      {usedMissing && <p className="small how-used"><b>{t('how.used')}</b> <span className="muted">{t(usedMissing === 'language' ? 'how.used.language' : 'how.used.none')}</span></p>}
      {used.length > 0 && (
        <div className="small how-used">
          <b title={t('how.used.help')}>{t('how.used')}</b>
          <ul>{used.map((u) => <li key={u.id} dir="auto">{u.title ?? t('how.deleted')} <span className="muted">({t(`how.kind.${u.kind}`)})</span></li>)}</ul>
          <p className="muted">{t('how.used.help')}</p>
        </div>
      )}
    </div>
  );
}

// ---- Buttons ----

function Actions({ d, onChanged, onClose, onEdit, onNavigate }) {
  const { t } = useI18n();
  const { message, reply, call, gap } = d;
  const [form, setForm] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canSend = onEdit && reply?.status === 'draft';

  async function send() {
    setBusy(true); setError('');
    try {
      await api(`/conversations/${message.conversationId}/messages/${reply.id}/approve`, { method: 'POST', body: { body: reply.text } });
      onChanged();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <footer>
      {/* No send button beside the open form: one click too many would reach the customer. */}
      {form && <LessonForm d={d} onCancel={() => setForm(false)} onSaved={() => { setForm(false); setSaved(true); }} />}
      {saved && <p className="ok" role="status">{t('how.lesson.saved')}</p>}
      {error && <p className="error">{error}</p>}
      {!form && <div className="actions">
        {canSend && <button type="button" className="primary" disabled={busy} onClick={send}>{t('how.send')}</button>}
        {canSend && <button type="button" disabled={busy} onClick={() => { onClose(); onEdit(reply.id); }}>{t('how.edit')}</button>}
        {!saved && !message.waiting && call?.category !== 'spam' && <button type="button" onClick={() => setForm(true)}>{t('how.lesson')}</button>}
        {!message.waiting && call?.category !== 'spam' && <button type="button" onClick={() => onNavigate('knowledge', { title: gap?.question ?? '', gapIds: gap?.ids ?? [] })}>{t('how.fact')}</button>}
      </div>}
      {gap && <p className="muted small">{t('how.gap', { question: gap.question })}</p>}
    </footer>
  );
}

function LessonForm({ d: { message, call, lesson }, onCancel, onSaved }) {
  const { t } = useI18n();
  const [question, setQuestion] = useState(message.text);
  const [reply, setReply] = useState(lesson.reply);
  const [channel, setChannel] = useState(message.channel);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(e) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      await api('/agent/examples', {
        method: 'POST',
        body: {
          customerMessage: question, idealReply: reply, category: call?.category || '', language: call?.language || '', channel,
          source: lesson.source, ...(lesson.messageId && { messageId: lesson.messageId }),
        },
      });
      onSaved();
    } catch (err) { setError(err.message); setBusy(false); }
  }

  return (
    <form className="how-form" onSubmit={save}>
      <div className="row"><h4>{t('how.lesson')}</h4>{call?.category && <CategoryPill category={call.category} />}</div>
      <p className="muted small">{t('how.lesson.help')}</p>
      <label>{t('agent.examples.customer')}<textarea dir="auto" rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} /></label>
      <label>{t('agent.examples.reply')}<textarea dir="auto" autoFocus rows={Math.min(9, Math.max(4, reply.split('\n').length + 1))} value={reply} onChange={(e) => setReply(e.target.value)} /></label>
      {lesson.nameLeft && reply === lesson.reply && <p className="error small">{t('agent.learn.name')}</p>}
      <label>{t('agent.examples.channel')}
        <select value={channel} onChange={(e) => setChannel(e.target.value)}>
          <option value="any">{t('agent.examples.anyChannel')}</option>
          <option value="email">{t('channel.email')}</option>
          <option value="whatsapp">{t('channel.whatsapp')}</option>
        </select>
      </label>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button className="primary" disabled={busy || question.trim().length < 2 || reply.trim().length < 2}>{t('how.lesson.save')}</button>
        <button type="button" onClick={onCancel}>{t('common.cancel')}</button>
      </div>
    </form>
  );
}
