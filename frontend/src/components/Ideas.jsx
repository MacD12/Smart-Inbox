import { useEffect, useState } from 'react';
import { Lightbulb, LoaderCircle, Sparkles } from 'lucide-react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';

const STATUSES = ['new', 'planned', 'done'];
const BLANK = /\[[^\]]+\]/; // a fact Claude did not know: the team must fill it in

/** Ideas: write your own and let Claude improve it, or ask Claude for new ones. Then plan them, or add them to the brain. */
export default function Ideas({ present, days, ai, onLearned, onNavigate }) {
  const { t, locale } = useI18n();
  const [ideas, setIdeas] = useState(null);
  const [tab, setTab] = useState('new');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(''); // improve | save | suggest
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => { api('/brain/ideas').then(setIdeas).catch((e) => setError(e.message)); }, []);

  async function add(kind) {
    setBusy(kind); setError(''); setNote('');
    try {
      const idea = kind === 'suggest' ? '' : text.trim();
      const added = kind === 'save'
        ? await api('/brain/ideas', { method: 'POST', body: { idea } })
        : await api('/brain/ideas/ask', { method: 'POST', body: { idea, days, language: locale } });
      setIdeas((list) => [...added, ...(list || [])]);
      setTab('new');
      if (idea) setText('');
      setNote(added.length ? t('brain.ideas.added', { n: added.length }) : t('brain.ideas.noneFound'));
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  }
  async function setStatus(idea, status) {
    const saved = await api(`/brain/ideas/${idea._id}`, { method: 'PATCH', body: { status } });
    setIdeas((list) => list.map((x) => (x._id === saved._id ? saved : x)));
  }
  async function remove(idea) {
    if (!confirm(t('brain.ideas.confirmDelete'))) return;
    await api(`/brain/ideas/${idea._id}`, { method: 'DELETE' });
    setIdeas((list) => list.filter((x) => x._id !== idea._id));
  }

  const count = (s) => (ideas || []).filter((x) => x.status === s).length;
  const shown = (ideas || []).filter((x) => x.status === tab);
  const spinner = <LoaderCircle size={16} className="spin" />;

  return (
    <section className="card ideas">
      <h3>{t('brain.ideas.title')}</h3>
      {!present && (
        <div className="idea-box">
          <label>{t('brain.ideas.yours')}
            <textarea dir="auto" rows={3} maxLength={2000} value={text} placeholder={t('brain.ideas.placeholder')} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="actions">
            <button className="primary with-icon" disabled={!!busy || ai.demo || text.trim().length < 3} onClick={() => add('improve')}>{busy === 'improve' ? spinner : <Sparkles size={16} />}{t('brain.ideas.improve')}</button>
            <button disabled={!!busy || text.trim().length < 3} onClick={() => add('save')}>{t('brain.ideas.save')}</button>
            <button className="with-icon push" disabled={!!busy || ai.demo} onClick={() => add('suggest')}>{busy === 'suggest' ? spinner : <Lightbulb size={16} />}{t('brain.ideas.suggest')}</button>
          </div>
          <p className="muted small" role="status">{busy && busy !== 'save' ? t('brain.ideas.thinking') : note || (ai.demo ? t('brain.ideas.needKey') : t('brain.ideas.cost'))}</p>
        </div>
      )}
      {error && <p className="error">{error}</p>}

      <div className="tabs">
        {STATUSES.map((s) => <button key={s} className={tab === s ? 'active' : ''} aria-pressed={tab === s} onClick={() => setTab(s)}>{t(`brain.ideas.status.${s}`)} ({count(s)})</button>)}
      </div>
      {ideas && shown.length === 0 && <p className="muted">{t(`brain.ideas.empty.${tab}`)}</p>}
      <div className="idea-list">
        {shown.map((x) => <Idea key={x._id} idea={x} present={present} onStatus={setStatus} onRemove={remove} onLearned={onLearned} onNavigate={onNavigate} />)}
      </div>
    </section>
  );
}

function Idea({ idea, present, onStatus, onRemove, onLearned, onNavigate }) {
  const { t, timeAgo } = useI18n();
  const [draft, setDraft] = useState(null); // { title, content } while adding it to the knowledge base
  const [added, setAdded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn) => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(false); } };

  const addToBrain = () => run(async () => {
    // If only the second step fails, trying again must not add the fact twice.
    if (!added) { await api('/knowledge', { method: 'POST', body: draft }); setAdded(true); }
    onLearned();
    await onStatus(idea, 'done');
  });
  const blank = draft && BLANK.test(`${draft.title} ${draft.content}`);

  return (
    <article className="idea">
      <div className="pills">
        <span className="pill section-pill">{t(`brain.ideas.area.${idea.area}`)}</span>
        {idea.action && <span className="pill">{t(`brain.ideas.impact.${idea.impact}`)}</span>}
      </div>
      <h4 dir="auto">{idea.title}</h4>
      {idea.why && <p dir="auto">{idea.why}</p>}
      {idea.action && <p dir="auto"><b>{t('brain.ideas.next')}</b> {idea.action}</p>}
      {!present && idea.original && idea.action && <p dir="auto" className="muted small">{t('brain.ideas.original', { text: idea.original })}</p>}
      <small className="muted">{t(`brain.ideas.origin.${idea.origin === 'claude' ? 'claude' : idea.action ? 'improved' : 'team'}`)} · {timeAgo(idea.doneAt || idea.createdAt)}</small>

      {!present && draft && (
        <div className="kb-form">
          <label>{t('kb.fieldTitle')}<input dir="auto" maxLength={200} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
          <label>{t('kb.fieldContent')}<textarea dir="auto" rows={5} maxLength={5000} value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} /></label>
          <p className={`small ${blank ? 'warn' : 'muted'}`}>{blank ? t('brain.ideas.fillBlanks') : t('brain.ideas.checkFacts')}</p>
          <div className="actions">
            <button className="primary" disabled={busy || blank || !draft.title.trim() || !draft.content.trim()} onClick={addToBrain}>{t('brain.ideas.addNow')}</button>
            <button disabled={busy} onClick={() => setDraft(null)}>{t('common.cancel')}</button>
          </div>
        </div>
      )}
      {error && <p className="error small">{error}</p>}
      {!present && !draft && (
        <div className="actions">
          {idea.status !== 'done' && idea.area === 'knowledge' && <button className="primary" onClick={() => setDraft({ title: idea.draftTitle || idea.title, content: idea.draftContent })}>{t('brain.ideas.toBrain')}</button>}
          {idea.status !== 'done' && idea.area === 'training' && <button className="primary" onClick={() => onNavigate('agent', { tab: 'examples' })}>{t('brain.ideas.toTraining')}</button>}
          {idea.status !== 'done' && ['automation', 'tone'].includes(idea.area) && <button onClick={() => onNavigate('settings')}>{t('brain.ideas.toSettings')}</button>}
          {idea.status === 'new' && <button disabled={busy} onClick={() => run(() => onStatus(idea, 'planned'))}>{t('brain.ideas.plan')}</button>}
          {idea.status !== 'done' && <button disabled={busy} onClick={() => run(() => onStatus(idea, 'done'))}>{t('brain.ideas.markDone')}</button>}
          {idea.status === 'done' && <button disabled={busy} onClick={() => run(() => onStatus(idea, 'new'))}>{t('brain.ideas.reopen')}</button>}
          <button className="link danger push" disabled={busy} onClick={() => run(() => onRemove(idea))}>{t('kb.delete')}</button>
        </div>
      )}
    </article>
  );
}
