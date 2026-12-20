import { useEffect, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import { api } from '../api.js';
import { contactLabel } from '../format.js';
import { useI18n } from '../i18n/context.js';
import { ChannelPill, CategoryPill, StatusPill, UrgencyDot } from '../components/Pills.jsx';
import DecisionPanel from '../components/DecisionPanel.jsx';
import EmailPreview from '../components/EmailPreview.jsx';

const FILTERS = ['', 'awaiting_approval', 'open', 'replied', 'closed'];

export default function Inbox({ tick, selectedId, onSelect, onNavigate }) {
  const { t, timeAgo } = useI18n();
  const [status, setStatus] = useState('awaiting_approval');
  const [channel, setChannel] = useState('');
  const [q, setQ] = useState('');
  const [list, setList] = useState({ items: [], total: 0 });
  const [how, setHow] = useState(null); // the message whose decision is open. Kept here: the conversation loads again with every new message
  const [editing, setEditing] = useState(null); // the draft to put the cursor in
  const [replies, setReplies] = useState({}); // own replies not sent yet, one per conversation: a text never moves to another customer
  const [look, setLook] = useState(null); // the reply shown as the customer gets it: { conversationId, body, sent }

  useEffect(() => {
    const params = new URLSearchParams({ ...(status && { status }), ...(channel && { channel }), ...(q && { q }) });
    const timer = setTimeout(() => api(`/conversations?${params}`).then(setList).catch(() => {}), 200);
    return () => clearTimeout(timer);
  }, [status, channel, q, tick]);

  return (
    <div className="inbox">
      <div className="list-pane">
        <div className="filters">
          <input placeholder={t('inbox.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="tabs">
            {FILTERS.map((f) => (
              <button key={f} className={status === f ? 'active' : ''} onClick={() => setStatus(f)}>{f ? t(`status.${f}`) : t('inbox.filter.all')}</button>
            ))}
          </div>
          <select value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="">{t('inbox.allChannels')}</option>
            <option value="email">{t('channel.email')}</option>
            <option value="whatsapp">{t('channel.whatsapp')}</option>
          </select>
        </div>
        <ul className="conv-list">
          {list.items.length === 0 && <li className="muted empty">{t('inbox.empty')}</li>}
          {list.items.map((c) => (
            <li key={c._id} className={`${selectedId === c._id ? 'selected' : ''} ${c.unread ? 'unread' : ''}`} onClick={() => onSelect(c._id)}>
              <div className="row">
                <b><UrgencyDot urgency={c.urgency} /> {contactLabel(c.contact, t('contact.unknown'))}</b>
                <span className="muted">{timeAgo(c.lastMessageAt)}</span>
              </div>
              {c.subject && <div className="subject">{c.subject}</div>}
              <div className="preview">{c.preview}</div>
              <div className="row pills"><ChannelPill channel={c.channel} /><CategoryPill category={c.category} /><StatusPill status={c.status} /></div>
            </li>
          ))}
        </ul>
      </div>
      <div className="detail-pane">
        {selectedId ? <Conversation key={selectedId} id={selectedId} tick={tick} reply={replies[selectedId] ?? ''} onReply={(text) => setReplies((all) => ({ ...all, [selectedId]: text }))} onHow={setHow} editing={editing} onEditing={() => setEditing(null)} onLook={setLook} /> : <p className="muted center">{t('inbox.select')}</p>}
      </div>
      {how && <DecisionPanel key={how} messageId={how} tick={tick} onClose={() => setHow(null)} onEdit={setEditing} onNavigate={onNavigate} />}
      {look && <EmailPreview {...look} onClose={() => setLook(null)} />}
    </div>
  );
}

function LookButton({ onClick, disabled }) {
  const { t } = useI18n();
  return <button type="button" className="look-open" disabled={disabled} onClick={onClick}><Eye size={14} aria-hidden="true" /> {t('mail.open')}</button>;
}

function Conversation({ id, tick, reply, onReply, onHow, editing, onEditing, onLook }) {
  const { t, timeAgo, languageName } = useI18n();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = () => api(`/conversations/${id}`).then(setData).catch((e) => setError(e.message));
  // A new message loads the conversation again, but what is on screen stays: an edited draft is not lost.
  useEffect(() => { setError(''); load(); }, [id, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(fn) {
    setBusy(true); setError('');
    try { await fn(); await load(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  if (error && !data) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">{t('common.loading')}</p>;
  const { conversation: c, messages, whatsapp } = data;
  const sendTemplate = () => run(() => api(`/conversations/${id}/whatsapp-template`, { method: 'POST' }));
  const look = c.channel === 'email' ? (body, sent = false) => onLook({ conversationId: id, body, sent }) : null;

  return (
    <div className="conversation">
      <header>
        <div>
          <h3>{contactLabel(c.contact, t('contact.unknown'))} {c.contact.company && <span className="muted">· {c.contact.company}</span>}</h3>
          <div className="muted">{c.contact.email || (c.contact.phone && `+${c.contact.phone}`)} · {t('inbox.language', { language: languageName(c.contact.language) })}</div>
        </div>
        <div className="pills">
          <ChannelPill channel={c.channel} /><CategoryPill category={c.category} /><StatusPill status={c.status} />
          {c.status !== 'closed'
            ? <button disabled={busy} onClick={() => run(() => api(`/conversations/${id}`, { method: 'PATCH', body: { status: 'closed' } }))}>{t('inbox.close')}</button>
            : <button disabled={busy} onClick={() => run(() => api(`/conversations/${id}`, { method: 'PATCH', body: { status: 'open' } }))}>{t('inbox.reopen')}</button>}
        </div>
      </header>
      {c.subject && <div className="subject-line">{c.subject}</div>}
      <div className="thread">
        {messages.map((m) => (m.status === 'draft' ? (
          <Draft key={m._id} message={m} busy={busy} focus={editing === m._id} onFocused={onEditing} onHow={m.ai?.replyTo && (() => onHow(m._id))} onLook={look}
            onApprove={(body) => run(() => api(`/conversations/${id}/messages/${m._id}/approve`, { method: 'POST', body: { body } }))}
            onReject={() => run(() => api(`/conversations/${id}/messages/${m._id}/reject`, { method: 'POST' }))} />
        ) : (
          <div key={m._id} className={`bubble ${m.direction} ${m.status}`}>
            {/* dir="auto" lets right-to-left messages (Arabic etc.) display correctly */}
            {look && m.direction === 'outbound' && m.status !== 'rejected' && <LookButton onClick={() => look(m.body, m.status === 'sent')} />}
            <div className="body" dir="auto">{m.body}</div>
            <div className="meta">
              {m.direction === 'outbound' && (
                <span>
                  {t(`sentBy.${m.sentBy}`)}
                  {m.delivery && m.status !== 'failed' && <span className={`tick ${m.delivery}`} title={t(`inbox.delivery.${m.delivery}`)}>{m.delivery === 'sent' ? ' ✓' : ' ✓✓'}</span>}
                  {m.status === 'failed' && ` · ${t('inbox.failed', { error: m.error })}`}
                  {m.status === 'rejected' && ` · ${t('inbox.rejectedDraft')}`}
                  {' · '}
                </span>
              )}
              {timeAgo(m.createdAt)}
              {/* A reply a person wrote alone has no decision. */}
              {(m.direction === 'inbound' || m.ai?.replyTo) && <>{' · '}<button className="link how-open" onClick={() => onHow(m._id)}>{t('how.open')}</button></>}
            </div>
            {m.ai?.reason && m.direction === 'outbound' && <div className="why">{t('inbox.why', { reason: m.ai.reason })}</div>}
          </div>
        )))}
      </div>
      {error && <p className="error">{error}</p>}
      {whatsapp && !whatsapp.windowOpen && (
        <div className="wa-window">
          <span>{t('inbox.waClosed')}</span>
          {whatsapp.template
            ? <button disabled={busy} onClick={sendTemplate}>{t('inbox.sendTemplate', { name: whatsapp.template })}</button>
            : <span className="muted small">{t('inbox.noTemplate')}</span>}
        </div>
      )}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); if (reply.trim()) run(async () => { await api(`/conversations/${id}/reply`, { method: 'POST', body: { body: reply } }); onReply(''); }); }}>
        <textarea dir="auto" placeholder={t('inbox.composer')} value={reply} onChange={(e) => onReply(e.target.value)} rows={3} />
        <div className="composer-actions">
          {look && <LookButton disabled={!reply.trim()} onClick={() => look(reply)} />}
          <button className="primary" disabled={busy || !reply.trim()}>{t('inbox.send')}</button>
        </div>
      </form>
    </div>
  );
}

function Draft({ message, busy, focus, onFocused, onHow, onLook, onApprove, onReject }) {
  const { t } = useI18n();
  const [text, setText] = useState(message.body);
  const box = useRef(null);
  useEffect(() => {
    if (!focus) return;
    box.current.scrollIntoView({ block: 'center' });
    box.current.focus();
    onFocused();
  }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps
  const pct = Math.round((message.ai?.confidence ?? 0) * 100);
  return (
    <div className="draft">
      <div className="draft-head">
        <b>{t('draft.title')}</b>
        <span className={`conf ${pct >= 85 ? 'hi' : pct >= 60 ? 'mid' : 'lo'}`}>{t('draft.confident', { pct })}</span>
      </div>
      <div className="why">{t('draft.needsPerson', { reason: message.ai?.reason })}</div>
      <textarea ref={box} dir="auto" value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(10, Math.max(3, text.split('\n').length + 1))} />
      <div className="actions">
        <button className="primary" disabled={busy || !text.trim()} onClick={() => onApprove(text)}>{text === message.body ? t('draft.approve') : t('draft.sendEdited')}</button>
        <button disabled={busy} onClick={onReject}>{t('draft.reject')}</button>
        {onLook && <LookButton disabled={!text.trim()} onClick={() => onLook(text)} />}
        {onHow && <button className="link push" onClick={onHow}>{t('how.open')}</button>}
      </div>
    </div>
  );
}
