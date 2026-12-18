import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';
import { ChannelPill, CategoryPill } from './Pills.jsx';

/** Agent → Improve: the two lists the agent makes itself. Nothing is saved without a person's click. */

function useList(path) {
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api(path).then(setList).catch((e) => setError(e.message)); }, [path]);
  return { list, error, remove: (item) => setList((l) => l.filter((x) => x !== item)) };
}

function List({ path, empty, render, onDone }) {
  const { t } = useI18n();
  const { list, error, remove } = useList(path);
  if (error) return <p className="error">{error}</p>;
  if (!list) return <p className="muted">{t('common.loading')}</p>;
  if (!list.length) return <p className="muted card">{t(empty)}</p>;
  return list.map((item) => render(item, () => { remove(item); onDone(); }));
}

/** Run a click: one at a time, with the error under the buttons. */
function useAction(onDone) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn) => {
    setBusy(true); setError('');
    try { await fn(); onDone(); } catch (e) { setError(e.message); setBusy(false); }
  };
  return { busy, error, run };
}

/** Claude drafts that were sent without a change, grouped by question. */
export function SuggestedExamples({ onOpen, onDone }) {
  return <List path="/agent/suggested" empty="agent.learn.emptySuggested" onDone={onDone} render={(s, done) => <Suggestion key={s.messageIds[0]} s={s} onOpen={onOpen} onDone={done} />} />;
}

function Suggestion({ s, onOpen, onDone }) {
  const { t, timeAgo } = useI18n();
  const [reply, setReply] = useState(s.reply);
  const { busy, error, run } = useAction(onDone);
  const save = () => run(() => api('/agent/examples', {
    method: 'POST',
    body: { customerMessage: s.question, idealReply: reply, category: s.category || '', language: s.language || '', channel: s.channel, source: 'approved', messageIds: s.messageIds },
  }));
  const dismiss = () => run(() => Promise.all(s.messageIds.map((id) => api(`/agent/review/${id}`, { method: 'POST', body: { status: 'dismissed' } }))));
  return (
    <div className="card review">
      <div className="row">
        <span className="pills">
          <b>{t('agent.learn.count', { n: s.count })}</b>
          <ChannelPill channel={s.channel} />
          {s.category && <CategoryPill category={s.category} />}
        </span>
        <span className="muted small">{timeAgo(s.at)} · <button className="link" onClick={() => onOpen(s.conversationId)}>{t('tasks.openChat')}</button></span>
      </div>
      <h4>{t('agent.review.customer')}</h4>
      <div className="quote" dir="auto">{s.question}</div>
      <label>{t('agent.learn.reply')}
        <textarea dir="auto" rows={Math.min(10, Math.max(3, reply.split('\n').length + 1))} value={reply} onChange={(e) => setReply(e.target.value)} />
      </label>
      {s.nameLeft && reply === s.reply && <p className="error small">{t('agent.learn.name')}</p>}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button className="primary" disabled={busy || reply.trim().length < 2} onClick={save}>{t('agent.learn.save')}</button>
        <button className="link" disabled={busy} onClick={dismiss}>{t('agent.review.dismiss')}</button>
      </div>
    </div>
  );
}

/** Questions the knowledge base does not answer, the same question once. */
export function MissingKnowledge({ onOpen, onDone }) {
  return <List path="/agent/gaps" empty="agent.learn.emptyGaps" onDone={onDone} render={(g, done) => <Gap key={g.ids[0]} g={g} onOpen={onOpen} onDone={done} />} />;
}

function Gap({ g, onOpen, onDone }) {
  const { t, timeAgo } = useI18n();
  const [kb, setKb] = useState(null); // { title, content } when the form is open
  const { busy, error, run } = useAction(onDone);
  const close = (status) => api('/agent/gaps/close', { method: 'POST', body: { ids: g.ids, status } });
  const save = () => run(async () => {
    await api('/knowledge', { method: 'POST', body: { title: kb.title, content: kb.content, tags: [] } });
    await close('added');
  });
  return (
    <div className="card review">
      <div className="row">
        <span className="pills"><b dir="auto">{g.question}</b><span className="pill">{t('agent.learn.count', { n: g.count })}</span></span>
        <span className="muted small">{timeAgo(g.at)} · <button className="link" onClick={() => onOpen(g.conversationId)}>{t('tasks.openChat')}</button></span>
      </div>
      {kb && (
        <div className="kb-form">
          <label>{t('agent.review.kbTitle')}<input dir="auto" value={kb.title} onChange={(e) => setKb({ ...kb, title: e.target.value })} /></label>
          <label>{t('agent.review.kbContent')}<textarea dir="auto" rows={3} value={kb.content} onChange={(e) => setKb({ ...kb, content: e.target.value })} /></label>
        </div>
      )}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        {kb
          ? <button className="primary" disabled={busy || !kb.title.trim() || !kb.content.trim()} onClick={save}>{t('agent.review.kbSave')}</button>
          : <button className="primary" disabled={busy} onClick={() => setKb({ title: g.question, content: '' })}>{t('agent.learn.addKnowledge')}</button>}
        <button className="link" disabled={busy} onClick={() => run(() => close('dismissed'))}>{t('agent.review.dismiss')}</button>
      </div>
    </div>
  );
}
